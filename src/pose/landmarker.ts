import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { Landmark, PoseFrame, PoseTrack, View } from '../analysis/types';

/**
 * Pose-Erkennung mit MediaPipe – vollständig lokal.
 * WebAssembly-Laufzeit und Modell werden von der eigenen Seite geladen
 * (siehe scripts/setup-assets.mjs), nicht von einem CDN.
 */
export type ModelVariant = 'lite' | 'full';

const BASE = import.meta.env.BASE_URL;
const cache = new Map<ModelVariant, Promise<PoseLandmarker>>();
let lastTimestamp = 0;
export let activeDelegate: 'GPU' | 'CPU' | null = null;

/**
 * MediaPipe enthält eine eingebaute Nutzungsstatistik, die Daten an
 * odml.pa.googleapis.com senden will (ohne Option zum Abschalten).
 * Zusätzlich zur Content-Security-Policy lehnen wir hier jede Anfrage an
 * fremde Server ab, bevor sie den Browser verlässt.
 */
function installPrivacyGuard(): void {
  const w = window as Window & { __fetchGuard?: boolean };
  if (w.__fetchGuard) return;
  w.__fetchGuard = true;
  const original = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin !== location.origin && url.protocol !== 'blob:' && url.protocol !== 'data:') {
      console.info(`Blocked (privacy): request to ${url.host}`);
      return Promise.reject(new TypeError('Requests to third-party servers are disabled.'));
    }
    return original(input, init);
  };
}

export function getLandmarker(variant: ModelVariant): Promise<PoseLandmarker> {
  installPrivacyGuard();
  let p = cache.get(variant);
  if (!p) {
    p = create(variant);
    cache.set(variant, p);
    p.catch(() => cache.delete(variant));
  }
  return p;
}

async function create(variant: ModelVariant): Promise<PoseLandmarker> {
  const fileset = await FilesetResolver.forVisionTasks(`${BASE}mediapipe/wasm`);
  const options = (delegate: 'GPU' | 'CPU') => ({
    baseOptions: { modelAssetPath: `${BASE}models/pose_landmarker_${variant}.task`, delegate },
    runningMode: 'VIDEO' as const,
    numPoses: 1,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  try {
    const lm = await PoseLandmarker.createFromOptions(fileset, options('GPU'));
    activeDelegate = 'GPU';
    return lm;
  } catch (err) {
    console.warn('GPU not available, using CPU', err);
    const lm = await PoseLandmarker.createFromOptions(fileset, options('CPU'));
    activeDelegate = 'CPU';
    return lm;
  }
}

export interface ExtractOptions {
  fps: number;
  variant: ModelVariant;
  onProgress?: (fraction: number) => void;
  /** Called when processing waits because the page is in the background. */
  onPause?: (paused: boolean) => void;
  /** Called when extraction switches to real-time playback (seeking not supported by the decoder). */
  onPlaybackMode?: () => void;
  signal?: AbortSignal;
}

/** How long a single seek may take before it is retried (ms). */
const SEEK_TIMEOUT = 4000;
/** After this many frames in a row that cannot be read, extraction stops. */
const MAX_CONSECUTIVE_FAILURES = 5;
/** Minimum usable length if the video stops responding before its end (s). */
const MIN_PARTIAL_SECONDS = 8;

/** A media element error (decode / format), as opposed to a timeout or a cancel. */
export class MediaReadError extends Error {
  constructor(
    message: string,
    readonly code: number | undefined,
  ) {
    super(message);
    this.name = 'MediaReadError';
  }
}

/** Once seeking failed on this device, later videos go straight to playback mode. */
let seekingBroken = false;

/**
 * Erkennt die Pose in jedem Bild. Primär per Seek (exaktes Raster), und falls der
 * Decoder das Springen nicht verträgt (z. B. Chrome auf manchen Android-Geräten
 * mit HEVC/HDR-Aufnahmen), per echter Wiedergabe mit requestVideoFrameCallback.
 */
export async function extractPoses(url: string, view: View, opts: ExtractOptions): Promise<PoseTrack> {
  const landmarker = await getLandmarker(opts.variant);
  if (!seekingBroken || !supportsFrameCallback()) {
    try {
      return await extractBySeeking(url, view, opts, landmarker);
    } catch (err) {
      if (!(err instanceof MediaReadError) || !supportsFrameCallback()) throw err;
      console.warn('Seeking failed, switching to playback mode', err);
      seekingBroken = true;
    }
  }
  opts.onPlaybackMode?.();
  opts.onProgress?.(0);
  return extractByPlayback(url, view, opts, landmarker);
}

function createVideo(url: string): HTMLVideoElement {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  return video;
}

function releaseVideo(video: HTMLVideoElement): void {
  video.pause();
  video.removeAttribute('src');
  video.load();
  video.remove();
}

function supportsFrameCallback(): boolean {
  return 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
}

function toLandmarks(res: ReturnType<PoseLandmarker['detectForVideo']>): Landmark[] | null {
  const pose = res.landmarks[0];
  return pose ? pose.map((p) => ({ x: p.x, y: p.y, z: p.z, v: p.visibility ?? 1 })) : null;
}

/** Spielt das Video Bild für Bild ab (per Seek) und erkennt in jedem Bild die Pose. */
async function extractBySeeking(
  url: string,
  view: View,
  opts: ExtractOptions,
  landmarker: PoseLandmarker,
): Promise<PoseTrack> {
  const video = createVideo(url);
  try {
    await once(video, 'loadeddata', opts.signal);
    const duration = await resolveDuration(video, opts.signal);
    const { videoWidth: width, videoHeight: height } = video;
    if (!width || !height) throw new Error('The video could not be read.');

    const frames: PoseFrame[] = [];
    const step = 1 / opts.fps;
    const count = Math.max(1, Math.floor(duration * opts.fps));
    const base = lastTimestamp + 1000;
    let failures = 0;
    for (let i = 0; i < count; i++) {
      throwIfAborted(opts.signal);
      const t = i * step;
      const ok = await seekReliably(video, t, opts);
      if (!ok) {
        failures++;
        if (failures >= MAX_CONSECUTIVE_FAILURES) {
          // Drop the unreadable tail and keep what was analysed so far.
          frames.length = Math.max(0, frames.length - (failures - 1));
          const usable = frames.length * step;
          if (usable >= MIN_PARTIAL_SECONDS) {
            console.warn(`Video stopped responding at ${t.toFixed(1)} s, using the first ${usable.toFixed(1)} s.`);
            opts.onProgress?.(1);
            return { frames, width, height, fps: opts.fps, duration: usable, view };
          }
          throw new Error(
            `The video stopped responding at ${t.toFixed(1)} s. Keep the screen on and this page open during the analysis. ${helpTip()}`,
          );
        }
        frames.push({ t, lm: null });
        continue;
      }
      failures = 0;
      const ts = base + Math.round(t * 1000);
      lastTimestamp = ts;
      frames.push({ t, lm: toLandmarks(landmarker.detectForVideo(video, ts)) });
      if (i % 5 === 0) opts.onProgress?.(i / count);
    }
    opts.onProgress?.(1);
    return { frames, width, height, fps: opts.fps, duration, view };
  } finally {
    releaseVideo(video);
  }
}

/** If no new frame arrives for this long while the page is visible, playback counts as stuck (ms). */
const PLAYBACK_STALL_TIMEOUT = 10000;

/**
 * Fallback: spielt das Video stumm in Echtzeit ab und wertet jedes gelieferte Bild aus.
 * Die Wiedergabe wird verlangsamt, wenn die Erkennung nicht mitkommt. Am Ende werden
 * die Bilder auf das feste Raster (fps) gelegt; kleine Lücken füllt die Aufbereitung.
 */
async function extractByPlayback(
  url: string,
  view: View,
  opts: ExtractOptions,
  landmarker: PoseLandmarker,
): Promise<PoseTrack> {
  const video = createVideo(url);
  // Some mobile browsers only decode reliably when the element is in the document.
  video.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
  document.body.append(video);
  try {
    await once(video, 'loadeddata', opts.signal);
    const { videoWidth: width, videoHeight: height } = video;
    if (!width || !height) throw new Error('The video could not be read.');
    const knownDuration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;

    const step = 1 / opts.fps;
    const captured: PoseFrame[] = [];
    const base = lastTimestamp + 1000;
    let next = 0;
    let lastMedia = 0;
    let avgDetect = step * 1000 * 0.5;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let lastFrameAt = performance.now();
      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        clearInterval(watchdog);
        video.removeEventListener('ended', onEnded);
        video.removeEventListener('error', onError);
        document.removeEventListener('visibilitychange', onVisibility);
        opts.signal?.removeEventListener('abort', onAbort);
        video.pause();
        if (err) reject(err);
        else resolve();
      };
      const onEnded = () => finish();
      const onError = () => finish(new MediaReadError(mediaErrorMessage(video), video.error?.code));
      const onAbort = () => finish(new DOMException('Cancelled', 'AbortError'));
      const play = () => video.play().catch((e: unknown) => !document.hidden && finish(e));
      const onVisibility = () => {
        opts.onPause?.(document.hidden);
        lastFrameAt = performance.now();
        if (!document.hidden) void play();
      };
      const onFrame = (_now: number, meta: { mediaTime: number }) => {
        if (settled) return;
        lastFrameAt = performance.now();
        const t = meta.mediaTime;
        if (t + step * 0.5 >= next) {
          const ts = Math.max(lastTimestamp + 1, base + Math.round(t * 1000));
          lastTimestamp = ts;
          const t0 = performance.now();
          captured.push({ t, lm: toLandmarks(landmarker.detectForVideo(video, ts)) });
          avgDetect = avgDetect * 0.8 + (performance.now() - t0) * 0.2;
          next = t + step;
          // Slow playback down so that (almost) every wanted frame is analysed.
          const rate = Math.min(1, Math.max(0.1, (step * 1000 * 0.8) / avgDetect));
          if (Math.abs(rate - video.playbackRate) > 0.05) video.playbackRate = rate;
        }
        lastMedia = Math.max(lastMedia, t);
        if (knownDuration) opts.onProgress?.(Math.min(0.99, t / knownDuration));
        video.requestVideoFrameCallback(onFrame);
      };
      const watchdog = setInterval(() => {
        if (document.hidden || video.paused) return;
        if (knownDuration && lastMedia >= knownDuration - 0.25) return finish();
        if (performance.now() - lastFrameAt > PLAYBACK_STALL_TIMEOUT) {
          finish(new Error(`Playback stopped at ${lastMedia.toFixed(1)} s. ${helpTip()}`));
        }
      }, 1000);
      video.addEventListener('ended', onEnded);
      video.addEventListener('error', onError);
      document.addEventListener('visibilitychange', onVisibility);
      opts.signal?.addEventListener('abort', onAbort);
      video.requestVideoFrameCallback(onFrame);
      video.playbackRate = 0.5;
      void play();
    });

    const duration = knownDuration || lastMedia + step;
    const frames = resampleToGrid(captured, opts.fps, duration);
    opts.onProgress?.(1);
    return { frames, width, height, fps: opts.fps, duration, view };
  } finally {
    releaseVideo(video);
  }
}

/** Legt unregelmäßig erfasste Bilder auf ein festes Zeitraster (nächstes Bild, sonst Lücke). */
export function resampleToGrid(captured: PoseFrame[], fps: number, duration: number): PoseFrame[] {
  const step = 1 / fps;
  const count = Math.max(1, Math.floor(duration * fps));
  const sorted = [...captured].sort((a, b) => a.t - b.t);
  const out: PoseFrame[] = [];
  let j = 0;
  for (let i = 0; i < count; i++) {
    const t = i * step;
    while (j + 1 < sorted.length && Math.abs(sorted[j + 1].t - t) <= Math.abs(sorted[j].t - t)) j++;
    const near = sorted[j];
    out.push({ t, lm: near && Math.abs(near.t - t) <= step * 0.75 ? near.lm : null });
  }
  return out;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
}

/**
 * Seeks to t and waits until the frame can be read. Mobile browsers sometimes
 * never fire "seeked" (screen locked, app switched, decoder suspended), so every
 * seek has a timeout and is retried once. While the page is hidden we wait for it
 * to become visible again instead of counting the time as a failure.
 */
async function seekReliably(video: HTMLVideoElement, t: number, opts: ExtractOptions): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    await waitUntilVisible(opts);
    // A tiny offset forces a real seek on retry even if the position looks unchanged.
    const target = attempt === 0 ? t : t + 0.001;
    const done = await seek(video, target, SEEK_TIMEOUT, opts.signal);
    if (done && (await frameReady(video, opts.signal))) return true;
    if (document.hidden) attempt--; // interrupted by the page going to the background: not the video's fault
  }
  return false;
}

async function waitUntilVisible(opts: ExtractOptions): Promise<void> {
  if (!document.hidden) return;
  opts.onPause?.(true);
  await new Promise<void>((resolve, reject) => {
    const check = () => {
      if (opts.signal?.aborted) {
        cleanup();
        reject(new DOMException('Cancelled', 'AbortError'));
      } else if (!document.hidden) {
        cleanup();
        resolve();
      }
    };
    const cleanup = () => {
      document.removeEventListener('visibilitychange', check);
      opts.signal?.removeEventListener('abort', check);
    };
    document.addEventListener('visibilitychange', check);
    opts.signal?.addEventListener('abort', check);
  });
  opts.onPause?.(false);
}

/** Waits (briefly) until the current frame has been decoded. */
async function frameReady(video: HTMLVideoElement, signal?: AbortSignal): Promise<boolean> {
  if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return true;
  try {
    await once(video, 'loadeddata', signal, SEEK_TIMEOUT);
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
  }
  return video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
}

function once(el: HTMLMediaElement, ev: string, signal?: AbortSignal, timeout?: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const ok = () => (cleanup(), resolve());
    const fail = () => (cleanup(), reject(new MediaReadError(mediaErrorMessage(el), el.error?.code)));
    const abort = () => (cleanup(), reject(new DOMException('Cancelled', 'AbortError')));
    const timer = timeout ? setTimeout(() => (cleanup(), reject(new Error('Timed out'))), timeout) : undefined;
    const cleanup = () => {
      clearTimeout(timer);
      el.removeEventListener(ev, ok);
      el.removeEventListener('error', fail);
      signal?.removeEventListener('abort', abort);
    };
    if (signal?.aborted) return abort();
    el.addEventListener(ev, ok);
    el.addEventListener('error', fail);
    signal?.addEventListener('abort', abort);
  });
}

/** Resolves true when the seek finished, false on timeout. Rejects on abort. */
function seek(video: HTMLVideoElement, t: number, timeout: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const finish = (value: boolean) => {
      cleanup();
      resolve(value);
    };
    const done = () => finish(true);
    const abort = () => {
      cleanup();
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    const fail = () => {
      cleanup();
      reject(new MediaReadError(mediaErrorMessage(video), video.error?.code));
    };
    const timer = setTimeout(() => finish(false), timeout);
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('seeked', done);
      video.removeEventListener('error', fail);
      signal?.removeEventListener('abort', abort);
    };
    if (signal?.aborted) return abort();
    if (video.error) return fail();
    video.addEventListener('seeked', done);
    video.addEventListener('error', fail);
    signal?.addEventListener('abort', abort);
    video.currentTime = t;
  });
}

const HELP_TIP_GENERIC =
  'Try closing other apps and reloading the page. If it keeps failing, try recording in 1080p at 30 fps with HDR off ' +
  '(Pixel: Camera settings → Video; iPhone: Settings → Camera → Formats → "Most Compatible").';

/** Firefox on Android often cannot decode HEVC phone recordings that Chrome plays without problems. */
const isFirefox = (): boolean => /firefox|fxios/i.test(navigator.userAgent);

/** Most likely fix first: Firefox users are pointed to Chrome, everyone else to the recording settings. */
function helpTip(): string {
  return isFirefox() ? `Please open this page in Chrome and try again. If it also fails there: ${HELP_TIP_GENERIC}` : HELP_TIP_GENERIC;
}

/** Explains a media error in plain words, including the browser's own detail and the most common fix. */
function mediaErrorMessage(video: HTMLMediaElement): string {
  const detail = video.error?.message ? ` (${video.error.message})` : '';
  switch (video.error?.code) {
    case MediaError.MEDIA_ERR_DECODE:
      return `The browser could not decode this video at ${video.currentTime.toFixed(1)} s${detail}. ${helpTip()}`;
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return `This browser cannot play this video format${detail}. ${helpTip()}`;
    default:
      return `The video could not be read${detail}. ${helpTip()}`;
  }
}

/** Manche Aufnahmen (z. B. WebM vom Handy) melden keine Dauer – dann ans Ende springen. */
async function resolveDuration(video: HTMLVideoElement, signal?: AbortSignal): Promise<number> {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  await seek(video, 1e7, SEEK_TIMEOUT * 2, signal);
  const d = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : video.currentTime;
  await seek(video, 0, SEEK_TIMEOUT, signal);
  if (!(d > 0)) throw new Error('The length of the video could not be determined. Please try an MP4 file.');
  return d;
}
