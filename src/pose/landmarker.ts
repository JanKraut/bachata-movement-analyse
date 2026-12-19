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
      console.info(`Blockiert (Datenschutz): Anfrage an ${url.host}`);
      return Promise.reject(new TypeError('Anfragen an fremde Server sind deaktiviert.'));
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
    console.warn('GPU nicht verfügbar, nutze CPU', err);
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
  signal?: AbortSignal;
}

/** How long a single seek may take before it is retried (ms). */
const SEEK_TIMEOUT = 4000;
/** After this many frames in a row that cannot be read, extraction stops. */
const MAX_CONSECUTIVE_FAILURES = 5;
/** Minimum usable length if the video stops responding before its end (s). */
const MIN_PARTIAL_SECONDS = 8;

/** Spielt das Video Bild für Bild ab (per Seek) und erkennt in jedem Bild die Pose. */
export async function extractPoses(url: string, view: View, opts: ExtractOptions): Promise<PoseTrack> {
  const landmarker = await getLandmarker(opts.variant);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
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
            `The video stopped responding at ${t.toFixed(1)} s. Keep the screen on and this page open during the analysis, ` +
              'or try another browser or an MP4 file.',
          );
        }
        frames.push({ t, lm: null });
        continue;
      }
      failures = 0;
      const ts = base + Math.round(t * 1000);
      lastTimestamp = ts;
      const res = landmarker.detectForVideo(video, ts);
      const pose = res.landmarks[0];
      const lm: Landmark[] | null = pose
        ? pose.map((p) => ({ x: p.x, y: p.y, z: p.z, v: p.visibility ?? 1 }))
        : null;
      frames.push({ t, lm });
      if (i % 5 === 0) opts.onProgress?.(i / count);
    }
    opts.onProgress?.(1);
    return { frames, width, height, fps: opts.fps, duration, view };
  } finally {
    video.removeAttribute('src');
    video.load();
  }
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
    const fail = () => (cleanup(), reject(new Error(mediaErrorMessage(el))));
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
      reject(new Error(mediaErrorMessage(video)));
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

/** Explains a media error in plain words, including the most common fix. */
function mediaErrorMessage(video: HTMLMediaElement): string {
  const tip =
    'Phone recordings in 4K, HDR or 60 fps are often too heavy: record in 1080p at 30 fps with HDR off ' +
    '(iPhone: Settings → Camera → Formats → "Most Compatible"), or close other apps and reload the page.';
  switch (video.error?.code) {
    case MediaError.MEDIA_ERR_DECODE:
      return `The browser could not decode this video at ${video.currentTime.toFixed(1)} s. ${tip}`;
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return `This browser cannot play this video format. ${tip}`;
    default:
      return `The video could not be read${video.error?.message ? ` (${video.error.message})` : ''}. ${tip}`;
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
