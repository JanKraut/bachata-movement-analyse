import { CORE_POINTS, LANDMARK_COUNT, LM, type PoseTrack } from './types';

/**
 * Aufbereitete Bewegungsdaten: pro Landmark eine Zeitreihe in Pixelkoordinaten,
 * Lücken interpoliert und geglättet. NaN = nicht verfügbar.
 */
export interface CleanTrack {
  t: Float64Array;
  x: Float64Array[];
  y: Float64Array[];
  /**
   * 3D-Weltkoordinaten (Meter) pro Landmark, geglättet wie x/y.
   * null, wenn das Video keine 3D-Daten enthält (z. B. synthetische Daten).
   */
  world: { x: Float64Array[]; y: Float64Array[]; z: Float64Array[] } | null;
  /**
   * 1, wenn die Kernpunkte im Frame verfügbar sind. In der Seitenansicht reicht
   * ein vollständiges Bein, weil das hintere Bein oft verdeckt ist.
   */
  valid: Uint8Array;
  /** Anteil der Frames, in denen eine Person erkannt wurde */
  detectionRate: number;
  /** Mittlere Sichtbarkeit der Kernpunkte (0..1) */
  meanVisibility: number;
}

export interface CleanOptions {
  minVisibility?: number;
  /** Maximale Lücke in Sekunden, die noch interpoliert wird */
  maxGapSec?: number;
  /** Fensterbreite der Glättung in Sekunden */
  smoothSec?: number;
}

export function cleanTrack(track: PoseTrack, opts: CleanOptions = {}): CleanTrack {
  const minVis = opts.minVisibility ?? 0.5;
  const maxGap = Math.max(1, Math.round((opts.maxGapSec ?? 0.5) * track.fps));
  const smoothWin = Math.max(1, Math.round((opts.smoothSec ?? 0.12) * track.fps) | 1);
  const n = track.frames.length;
  const t = new Float64Array(n);
  const x: Float64Array[] = [];
  const y: Float64Array[] = [];
  for (let k = 0; k < LANDMARK_COUNT; k++) {
    x.push(new Float64Array(n).fill(NaN));
    y.push(new Float64Array(n).fill(NaN));
  }

  const hasWorld = track.frames.some((f) => f.lm?.[LM.L_HIP]?.w);
  const wx: Float64Array[] = [];
  const wy: Float64Array[] = [];
  const wz: Float64Array[] = [];
  if (hasWorld) {
    for (let k = 0; k < LANDMARK_COUNT; k++) {
      wx.push(new Float64Array(n).fill(NaN));
      wy.push(new Float64Array(n).fill(NaN));
      wz.push(new Float64Array(n).fill(NaN));
    }
  }

  let detected = 0;
  let visSum = 0;
  let visCount = 0;
  track.frames.forEach((f, i) => {
    t[i] = f.t;
    if (!f.lm) return;
    detected++;
    for (const k of CORE_POINTS) {
      visSum += f.lm[k]?.v ?? 0;
      visCount++;
    }
    for (let k = 0; k < LANDMARK_COUNT; k++) {
      const p = f.lm[k];
      if (!p || p.v < minVis) continue;
      x[k][i] = p.x * track.width;
      y[k][i] = p.y * track.height;
      if (hasWorld && p.w) {
        wx[k][i] = p.w[0];
        wy[k][i] = p.w[1];
        wz[k][i] = p.w[2];
      }
    }
  });

  const smooth = (a: Float64Array) => movingAverage(interpolateGaps(a, maxGap), smoothWin);
  for (let k = 0; k < LANDMARK_COUNT; k++) {
    x[k] = smooth(x[k]);
    y[k] = smooth(y[k]);
    if (hasWorld) {
      wx[k] = smooth(wx[k]);
      wy[k] = smooth(wy[k]);
      wz[k] = smooth(wz[k]);
    }
  }

  const has = (k: number, i: number) => Number.isFinite(x[k][i]) && Number.isFinite(y[k][i]);
  const leg = (h: number, k: number, a: number, i: number) => has(h, i) && has(k, i) && has(a, i);
  const valid = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    valid[i] =
      track.view === 'side'
        ? (has(LM.L_SHOULDER, i) || has(LM.R_SHOULDER, i)) &&
          (leg(LM.L_HIP, LM.L_KNEE, LM.L_ANKLE, i) || leg(LM.R_HIP, LM.R_KNEE, LM.R_ANKLE, i))
          ? 1
          : 0
        : CORE_POINTS.every((k) => has(k, i))
          ? 1
          : 0;
  }

  return {
    t,
    x,
    y,
    world: hasWorld ? { x: wx, y: wy, z: wz } : null,
    valid,
    detectionRate: n ? detected / n : 0,
    meanVisibility: visCount ? visSum / visCount : 0,
  };
}

/** Füllt NaN-Lücken bis maxGap Samples linear auf. Ränder bleiben NaN. */
export function interpolateGaps(src: Float64Array, maxGap: number): Float64Array {
  const out = Float64Array.from(src);
  let last = -1;
  for (let i = 0; i < out.length; i++) {
    if (!Number.isFinite(out[i])) continue;
    if (last >= 0 && i - last > 1 && i - last - 1 <= maxGap) {
      const a = out[last];
      const b = out[i];
      for (let j = last + 1; j < i; j++) out[j] = a + ((b - a) * (j - last)) / (i - last);
    }
    last = i;
  }
  return out;
}

/** Zentrierter gleitender Mittelwert, der NaN-Werte ignoriert. */
export function movingAverage(src: ArrayLike<number>, win: number): Float64Array {
  const n = src.length;
  const out = new Float64Array(n).fill(NaN);
  const h = Math.floor(win / 2);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(src[i])) continue;
    let s = 0;
    let c = 0;
    for (let j = Math.max(0, i - h); j <= Math.min(n - 1, i + h); j++) {
      const v = src[j];
      if (Number.isFinite(v)) {
        s += v;
        c++;
      }
    }
    out[i] = s / c;
  }
  return out;
}

/** Gleitende Standardabweichung (zentriert), NaN-tolerant. */
export function rollingStd(src: ArrayLike<number>, win: number): Float64Array {
  const n = src.length;
  const out = new Float64Array(n);
  const h = Math.floor(win / 2);
  for (let i = 0; i < n; i++) {
    let s = 0;
    let s2 = 0;
    let c = 0;
    for (let j = Math.max(0, i - h); j <= Math.min(n - 1, i + h); j++) {
      const v = src[j];
      if (Number.isFinite(v)) {
        s += v;
        s2 += v * v;
        c++;
      }
    }
    out[i] = c > 1 ? Math.sqrt(Math.max(0, s2 / c - (s / c) ** 2)) : 0;
  }
  return out;
}

export function nanMean(a: ArrayLike<number>): number {
  let s = 0;
  let c = 0;
  for (let i = 0; i < a.length; i++) {
    if (Number.isFinite(a[i])) {
      s += a[i];
      c++;
    }
  }
  return c ? s / c : NaN;
}
