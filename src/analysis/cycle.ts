import type { FeatureSeries } from './features';
import { rollingStd } from './signal';
import { FEATURE_KEYS, type FeatureKey, type ViewFamily } from './types';

/** Anzahl der Phasen-Stützstellen pro 8er-Zyklus. */
export const BINS = 64;

export interface CycleProfile {
  /** Dauer eines 8er-Zyklus in Sekunden */
  period: number;
  /** Zeitpunkt, an dem ein Zyklus beginnt (Phase 0) */
  t0: number;
  /** Index-Bereich der aktiven Tanzphase */
  i0: number;
  i1: number;
  /** Anzahl der getanzten Zyklen im aktiven Bereich */
  cycles: number;
  /** Güte der Periodenschätzung (0..1), 1 bei vorgegebenem Takt */
  confidence: number;
  /** true, wenn Takt und erste „1“ vorgegeben wurden */
  fromBeat: boolean;
  family: ViewFamily;
  mean: Record<FeatureKey, Float64Array>;
  std: Record<FeatureKey, Float64Array>;
}

export interface BeatInfo {
  bpm: number;
  /** Zeitpunkt der ersten „1“ in Sekunden */
  firstCountSec: number;
}

export class AnalysisError extends Error {}

/** Signale, an denen Bewegung und Zyklus erkannt werden. */
function cycleSignals(s: FeatureSeries, family: ViewFamily): Float64Array[] {
  return family === 'side' ? [s.bounce, s.kneeBend] : [s.hipShift, s.hipTilt];
}

/** Findet den Bereich, in dem tatsächlich getanzt wird (ohne Stillstand am Anfang/Ende). */
export function activeRange(s: FeatureSeries, family: ViewFamily = 'frontal'): [number, number] {
  const n = s.t.length;
  const fps = estimateFps(s.t);
  const win = Math.max(3, Math.round(fps));
  const signals = family === 'side' ? cycleSignals(s, family) : [s.hipShift];
  // Jedes Signal auf sein Maximum normieren, dann das stärkste pro Frame nehmen
  const sd = new Float64Array(n);
  let any = false;
  for (const sig of signals) {
    const r = rollingStd(sig, win);
    let m = 0;
    for (let i = 0; i < n; i++) if (r[i] > m) m = r[i];
    if (!(m > 0)) continue;
    any = true;
    for (let i = 0; i < n; i++) sd[i] = Math.max(sd[i], r[i] / m);
  }
  if (!any) {
    throw new AnalysisError(family === 'side' ? 'No movement detected. Is your whole body in frame?' : 'No hip movement detected.');
  }
  const thr = 0.25;
  let i0 = 0;
  while (i0 < n && !(sd[i0] > thr)) i0++;
  let i1 = n - 1;
  while (i1 > i0 && !(sd[i1] > thr)) i1--;
  return [i0, i1];
}

export function estimateFps(t: ArrayLike<number>): number {
  if (t.length < 2) return 30;
  return (t.length - 1) / (t[t.length - 1] - t[0]);
}

/**
 * Schätzt die Dauer eines 8er-Zyklus über die Autokorrelation von seitlicher
 * Hüftverschiebung und Hüftneigung (beide wiederholen sich einmal pro Zyklus).
 */
export function estimatePeriod(
  s: FeatureSeries,
  i0: number,
  i1: number,
  minSec = 1.5,
  maxSec = 8,
  family: ViewFamily = 'frontal',
): { period: number; confidence: number } {
  if (family === 'side') return estimateSidePeriod(s, i0, i1);
  const fps = estimateFps(s.t);
  const n = i1 - i0 + 1;
  const kMin = Math.max(2, Math.floor(minSec * fps));
  const kMax = Math.min(Math.floor(maxSec * fps), Math.floor(n * 0.7));
  if (kMax <= kMin + 2) {
    throw new AnalysisError('Video too short: please dance at least two complete 8-count cycles.');
  }
  const signals = cycleSignals(s, 'frontal').map((a) => zNormalize(a.subarray(i0, i1 + 1)));
  const r = autocorr(signals, kMin - 1, kMax + 1);
  const peaks: number[] = [];
  for (let k = kMin; k <= kMax; k++) if (r[k] > 0 && r[k] >= r[k - 1] && r[k] >= r[k + 1]) peaks.push(k);
  if (!peaks.length) throw new AnalysisError('No repeating movement cycle found. Please dance at least two complete 8-count cycles at a steady pace.');
  const best = Math.max(...peaks.map((k) => r[k]));
  const k = peaks.find((p) => r[p] >= 0.85 * best)!;
  // Parabolische Verfeinerung zwischen den Samples
  const a = r[k - 1];
  const b = r[k];
  const c = r[k + 1];
  const denom = a - 2 * b + c;
  const off = denom !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom)) : 0;
  return { period: (k + off) / fps, confidence: Math.max(0, Math.min(1, b)) };
}

/** Mittlere Autokorrelation mehrerer z-normierter Signale für Verschiebungen lo..hi. */
function autocorr(signals: Float64Array[], lo: number, hi: number): Float64Array {
  const n = signals[0].length;
  const r = new Float64Array(hi + 1);
  for (let k = Math.max(0, lo); k <= hi; k++) {
    let acc = 0;
    for (const x of signals) {
      let sum = 0;
      for (let i = 0; i + k < n; i++) sum += x[i] * x[i + k];
      acc += sum / Math.max(1, n - k);
    }
    r[k] = acc / signals.length;
  }
  return r;
}

/** Parabolische Verfeinerung eines Maximums bei k. */
function refine(r: Float64Array, k: number): number {
  const a = r[k - 1];
  const b = r[k];
  const c = r[k + 1];
  const denom = a - 2 * b + c;
  return k + (denom !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom)) : 0);
}

/**
 * Seitenansicht: Ohne seitliche Hüftbewegung gibt es kein klares 8er-Signal. Die Hüfte
 * geht aber bei jedem Schritt auf und ab. Daraus wird die Dauer eines Schlags
 * geschätzt (60–180 BPM), der 8er-Zyklus ist 8 Schläge lang und wird, wenn das Video
 * lang genug ist, an der Autokorrelation um 8 Schläge nachgeschärft.
 */
export function estimateSidePeriod(s: FeatureSeries, i0: number, i1: number): { period: number; confidence: number } {
  const fps = estimateFps(s.t);
  const n = i1 - i0 + 1;
  const signals = cycleSignals(s, 'side').map((a) => zNormalize(a.subarray(i0, i1 + 1)));
  const bMin = Math.max(2, Math.floor((60 / 180) * fps));
  const bMax = Math.ceil((60 / 60) * fps);
  if (n < 8 * bMin * 1.5) {
    throw new AnalysisError('Video too short: please dance at least two complete 8-count cycles.');
  }
  const r = autocorr(signals, bMin - 1, bMax + 1);
  const peaks: number[] = [];
  for (let k = bMin; k <= bMax; k++) if (r[k] > 0 && r[k] >= r[k - 1] && r[k] >= r[k + 1]) peaks.push(k);
  if (!peaks.length) {
    throw new AnalysisError('No steady step rhythm found. Please dance at a steady pace, or enter the BPM under “Set the beat”.');
  }
  const best = Math.max(...peaks.map((k) => r[k]));
  const kb = peaks.find((p) => r[p] >= 0.85 * best)!;
  const beat = refine(r, kb);
  let period = (8 * beat) / fps;

  // Nachschärfen über die volle Zykluslänge, falls genug Wiederholungen vorhanden sind
  const lo = Math.floor(7.4 * beat);
  const hi = Math.ceil(8.6 * beat);
  if (hi + 1 < n * 0.7) {
    const rc = autocorr(signals, lo - 1, hi + 1);
    let kc = lo;
    for (let k = lo; k <= hi; k++) if (rc[k] > rc[kc]) kc = k;
    if (kc > lo && kc < hi) period = refine(rc, kc) / fps;
  }
  return { period, confidence: Math.max(0, Math.min(1, r[kb])) };
}

function zNormalize(a: ArrayLike<number>): Float64Array {
  let s = 0;
  let c = 0;
  for (let i = 0; i < a.length; i++) if (Number.isFinite(a[i])) (s += a[i]), c++;
  const m = c ? s / c : 0;
  let v = 0;
  for (let i = 0; i < a.length; i++) if (Number.isFinite(a[i])) v += (a[i] - m) ** 2;
  const sd = c ? Math.sqrt(v / c) || 1 : 1;
  const out = new Float64Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = Number.isFinite(a[i]) ? (a[i] - m) / sd : 0;
  return out;
}

/** Faltet eine Zeitreihe auf einen Zyklus: Mittelwert und Streuung pro Phasen-Bin. */
export function fold(
  values: Float64Array,
  t: Float64Array,
  i0: number,
  i1: number,
  period: number,
  t0: number,
): { mean: Float64Array; std: Float64Array } {
  const sum = new Float64Array(BINS);
  const sum2 = new Float64Array(BINS);
  const cnt = new Float64Array(BINS);
  for (let i = i0; i <= i1; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    const ph = mod((t[i] - t0) / period, 1);
    const b = Math.min(BINS - 1, Math.floor(ph * BINS));
    sum[b] += v;
    sum2[b] += v * v;
    cnt[b]++;
  }
  const mean = new Float64Array(BINS).fill(NaN);
  const std = new Float64Array(BINS).fill(NaN);
  for (let b = 0; b < BINS; b++) {
    if (!cnt[b]) continue;
    mean[b] = sum[b] / cnt[b];
    std[b] = Math.sqrt(Math.max(0, sum2[b] / cnt[b] - mean[b] ** 2));
  }
  return { mean: fillCircular(mean), std: fillCircular(std) };
}

/** Füllt leere Bins durch lineare Interpolation (zyklisch). */
function fillCircular(a: Float64Array): Float64Array {
  const n = a.length;
  const idx: number[] = [];
  for (let i = 0; i < n; i++) if (Number.isFinite(a[i])) idx.push(i);
  if (!idx.length) return a.fill(0);
  const out = Float64Array.from(a);
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(out[i])) continue;
    let prev = idx[idx.length - 1];
    let next = idx[0];
    for (const j of idx) {
      if (j < i) prev = j;
      if (j > i) {
        next = j;
        break;
      }
    }
    const dPrev = mod(i - prev, n);
    const dNext = mod(next - i, n);
    out[i] = (a[prev] * dNext + a[next] * dPrev) / (dPrev + dNext || 1);
  }
  return out;
}

/** Erstellt das Zyklus-Profil (Durchschnittszyklus) eines Videos. */
export function buildProfile(s: FeatureSeries, beat?: BeatInfo, family: ViewFamily = 'frontal'): CycleProfile {
  const [i0, i1] = activeRange(s, family);
  let period: number;
  let confidence: number;
  let t0: number;
  const fromBeat = !!beat && beat.bpm > 0;

  if (fromBeat) {
    period = (8 * 60) / beat!.bpm;
    confidence = 1;
    t0 = beat!.firstCountSec;
  } else {
    ({ period, confidence } = estimatePeriod(s, i0, i1, 1.5, 8, family));
    t0 = s.t[i0];
    if (family === 'frontal') {
      // Phase 0 = Hüfte passiert die Mitte und bewegt sich nach links.
      const shift = fold(s.hipShift, s.t, i0, i1, period, t0).mean;
      const b = upwardZeroCrossing(shift);
      t0 += (b / BINS) * period;
    }
    // Seitenansicht ohne Takt: Phase 0 = Tanzbeginn; der Vergleich gleicht die Lage aus.
  }

  const mean = {} as Record<FeatureKey, Float64Array>;
  const std = {} as Record<FeatureKey, Float64Array>;
  for (const key of FEATURE_KEYS) {
    const f = fold(s[key], s.t, i0, i1, period, t0);
    mean[key] = f.mean;
    std[key] = f.std;
  }
  const cycles = (s.t[i1] - s.t[i0]) / period;
  if (cycles < 1.5) {
    throw new AnalysisError('Too few repetitions: please dance at least two complete 8-count cycles.');
  }
  return { period, t0, i0, i1, cycles, confidence, fromBeat, family, mean, std };
}

function upwardZeroCrossing(a: Float64Array): number {
  const n = a.length;
  let m = 0;
  for (let i = 0; i < n; i++) m += a[i] / n;
  let best = 0;
  let bestSlope = -Infinity;
  for (let i = 0; i < n; i++) {
    const cur = a[i] - m;
    const nxt = a[(i + 1) % n] - m;
    if (cur <= 0 && nxt > 0 && nxt - cur > bestSlope) {
      bestSlope = nxt - cur;
      best = i + -cur / (nxt - cur);
    }
  }
  return best;
}

/**
 * Sucht die zyklische Verschiebung k, sodass student[(i + k) % BINS] ≈ ref[i].
 * Gleicht aus, dass Schüler und Lehrer an einer anderen Stelle im Zyklus beginnen.
 */
export function alignShift(ref: CycleProfile, stu: CycleProfile): number {
  const keys: [FeatureKey, number][] =
    ref.family === 'side'
      ? [
          ['kneeBend', 1],
          ['bounce', 1],
        ]
      : [
          ['hipShift', 1],
          ['hipTilt', 1],
        ];
  let bestK = 0;
  let bestScore = -Infinity;
  for (let k = 0; k < BINS; k++) {
    let score = 0;
    for (const [key, w] of keys) score += w * pearson(ref.mean[key], roll(stu.mean[key], k));
    if (score > bestScore) {
      bestScore = score;
      bestK = k;
    }
  }
  return bestK;
}

export function roll(a: Float64Array, k: number): Float64Array {
  const n = a.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = a[(((i + k) % n) + n) % n];
  return out;
}

function pearson(a: Float64Array, b: Float64Array): number {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) (ma += a[i] / n), (mb += b[i] / n);
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    sab += (a[i] - ma) * (b[i] - mb);
    saa += (a[i] - ma) ** 2;
    sbb += (b[i] - mb) ** 2;
  }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0;
}

export function mod(a: number, m: number): number {
  return ((a % m) + m) % m;
}

/** Phase (0..1) eines Zeitpunkts innerhalb des Zyklus. */
export function phaseAt(p: CycleProfile, t: number): number {
  return mod((t - p.t0) / p.period, 1);
}
