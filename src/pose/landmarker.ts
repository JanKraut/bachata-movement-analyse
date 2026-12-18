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
  signal?: AbortSignal;
}

/** Spielt das Video Bild für Bild ab (per Seek) und erkennt in jedem Bild die Pose. */
export async function extractPoses(url: string, view: View, opts: ExtractOptions): Promise<PoseTrack> {
  const landmarker = await getLandmarker(opts.variant);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  await once(video, 'loadeddata');
  const duration = await resolveDuration(video);
  const { videoWidth: width, videoHeight: height } = video;
  if (!width || !height) throw new Error('Video konnte nicht gelesen werden.');

  const frames: PoseFrame[] = [];
  const step = 1 / opts.fps;
  const count = Math.max(1, Math.floor(duration * opts.fps));
  const base = lastTimestamp + 1000;
  for (let i = 0; i < count; i++) {
    if (opts.signal?.aborted) throw new DOMException('Abgebrochen', 'AbortError');
    const t = i * step;
    await seek(video, t);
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
  video.removeAttribute('src');
  video.load();
  return { frames, width, height, fps: opts.fps, duration, view };
}

function once(el: HTMLMediaElement, ev: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ok = () => (cleanup(), resolve());
    const fail = () => (cleanup(), reject(new Error('Videoformat wird von diesem Browser nicht unterstützt.')));
    const cleanup = () => {
      el.removeEventListener(ev, ok);
      el.removeEventListener('error', fail);
    };
    el.addEventListener(ev, ok);
    el.addEventListener('error', fail);
  });
}

function seek(video: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      video.removeEventListener('seeked', done);
      resolve();
    };
    video.addEventListener('seeked', done);
    video.currentTime = t;
  });
}

/** Manche Aufnahmen (z. B. WebM vom Handy) melden keine Dauer – dann ans Ende springen. */
async function resolveDuration(video: HTMLVideoElement): Promise<number> {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  await seek(video, 1e7);
  const d = video.currentTime;
  await seek(video, 0);
  return d;
}
