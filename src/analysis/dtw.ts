/**
 * Dynamic Time Warping für mehrdimensionale Zeitreihen.
 * Liefert den optimalen Pfad zwischen Referenz (a) und Schüler (b).
 */
export interface DtwResult {
  /** Paare [i, j] vom Anfang bis zum Ende */
  path: [number, number][];
  /** Mittlere Kosten pro Pfadschritt */
  cost: number;
}

/**
 * @param a Referenz: a[i] = Merkmalsvektor im Frame i
 * @param b Schüler
 * @param bandFrac Breite des erlaubten Korridors um die Diagonale (Anteil der Länge)
 */
export interface DtwOptions {
  /** Breite des Korridors in Samples (Standard: 30 % der Länge) */
  band?: number;
  /** Mitte des Korridors für Zeile i (Standard: Diagonale) */
  center?: (i: number) => number;
  /** Aufschlag für reine Horizontal-/Vertikalschritte (gegen degenerierte Pfade) */
  skewPenalty?: number;
}

export function dtw(a: Float64Array[], b: Float64Array[], opts: DtwOptions = {}): DtwResult {
  const n = a.length;
  const m = b.length;
  if (!n || !m) return { path: [], cost: Infinity };
  const band = opts.band ?? Math.max(Math.ceil(0.3 * Math.max(n, m)), Math.abs(n - m) + 5);
  const centerOf = opts.center ?? ((i: number) => (i * (m - 1)) / Math.max(1, n - 1));
  const D = new Float64Array(n * m).fill(Infinity);
  const skewPenalty = opts.skewPenalty ?? 0.15;

  for (let i = 0; i < n; i++) {
    const center = centerOf(i);
    const clampJ = (j: number) => Math.max(0, Math.min(m - 1, j));
    let j0 = clampJ(Math.floor(center - band));
    let j1 = clampJ(Math.ceil(center + band));
    // Anfang und Ende müssen erreichbar bleiben
    if (i === 0) j0 = 0;
    if (i === n - 1) j1 = m - 1;
    for (let j = j0; j <= j1; j++) {
      const c = dist(a[i], b[j]);
      if (i === 0 && j === 0) {
        D[0] = c;
        continue;
      }
      let best = Infinity;
      if (i > 0 && j > 0) best = D[(i - 1) * m + j - 1];
      if (i > 0) best = Math.min(best, D[(i - 1) * m + j] + skewPenalty);
      if (j > 0) best = Math.min(best, D[i * m + j - 1] + skewPenalty);
      D[i * m + j] = c + best;
    }
  }

  const path: [number, number][] = [];
  let i = n - 1;
  let j = m - 1;
  path.push([i, j]);
  while (i > 0 || j > 0) {
    const diag = i > 0 && j > 0 ? D[(i - 1) * m + j - 1] : Infinity;
    const up = i > 0 ? D[(i - 1) * m + j] + skewPenalty : Infinity;
    const left = j > 0 ? D[i * m + j - 1] + skewPenalty : Infinity;
    if (diag <= up && diag <= left) {
      i--;
      j--;
    } else if (up <= left) i--;
    else j--;
    path.push([i, j]);
  }
  path.reverse();
  return { path, cost: D[n * m - 1] / path.length };
}

function dist(p: Float64Array, q: Float64Array): number {
  let s = 0;
  let c = 0;
  for (let k = 0; k < p.length; k++) {
    const d = p[k] - q[k];
    if (Number.isFinite(d)) {
      s += d * d;
      c++;
    }
  }
  return c ? Math.sqrt(s / c) : 1;
}

/**
 * Sucht die lineare Zeitabbildung j ≈ a · i + b (Tempoverhältnis a, Versatz b in Samples),
 * unter der die beiden Reihen am besten übereinstimmen. Robust gegen sich wiederholende
 * Muster, weil immer die ganze Überlappung zählt.
 */
export function linearAlign(a: Float64Array[], b: Float64Array[], minOverlap = 0.6): { a: number; b: number; cost: number } {
  const n = a.length;
  const m = b.length;
  let best = { a: m / Math.max(1, n), b: 0, cost: Infinity };
  for (let ratio = 0.7; ratio <= 1.4001; ratio += 0.01) {
    // Versatz so, dass mindestens minOverlap der Referenz im Schülervideo liegt
    const bMin = Math.floor(-ratio * n * (1 - minOverlap));
    const bMax = Math.ceil(m - ratio * n * minOverlap);
    for (let off = bMin; off <= bMax; off++) {
      let sum = 0;
      let cnt = 0;
      for (let i = 0; i < n; i += 2) {
        const j = Math.round(ratio * i + off);
        if (j < 0 || j >= m) continue;
        sum += dist(a[i], b[j]);
        cnt++;
      }
      if (cnt < (minOverlap * n) / 2) continue;
      // Leichte Bevorzugung großer Überlappung
      const cost = sum / cnt + 0.15 * (1 - (2 * cnt) / n);
      if (cost < best.cost) best = { a: ratio, b: off, cost };
    }
  }
  return best;
}

/**
 * Monotone, geglättete Zeitabbildung Referenz → Schüler aus einem DTW-Pfad.
 * Die Glättung entfernt lokale Abweichungen (die wollen wir ja bewerten) und
 * behält Tempo- und Startunterschiede.
 */
export class TimeMap {
  private readonly ref: Float64Array;
  private readonly stu: Float64Array;

  constructor(refTimes: Float64Array, stuTimes: Float64Array) {
    this.ref = refTimes;
    this.stu = stuTimes;
  }

  static fromPath(path: [number, number][], refT: ArrayLike<number>, stuT: ArrayLike<number>, smoothSec: number): TimeMap {
    const n = refT.length;
    const sum = new Float64Array(n);
    const cnt = new Float64Array(n);
    for (const [i, j] of path) {
      sum[i] += stuT[j];
      cnt[i]++;
    }
    const raw = new Float64Array(n);
    for (let i = 0; i < n; i++) raw[i] = cnt[i] ? sum[i] / cnt[i] : NaN;
    // Lücken auffüllen (sollte bei DTW nicht vorkommen)
    for (let i = 1; i < n; i++) if (!Number.isFinite(raw[i])) raw[i] = raw[i - 1];

    const dt = n > 1 ? (refT[n - 1] - refT[0]) / (n - 1) : 1;
    const h = Math.max(1, Math.round(smoothSec / dt / 2));
    // Glätten über die Abweichung von der Gesamtgeraden, damit die Ränder nicht abknicken.
    const slope = n > 1 ? (raw[n - 1] - raw[0]) / (refT[n - 1] - refT[0] || 1) : 1;
    const resid = Float64Array.from(raw, (v, i) => v - (raw[0] + slope * (refT[i] - refT[0])));
    const smooth = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      let c = 0;
      for (let k = Math.max(0, i - h); k <= Math.min(n - 1, i + h); k++) {
        s += resid[k];
        c++;
      }
      smooth[i] = raw[0] + slope * (refT[i] - refT[0]) + s / c;
    }
    for (let i = 1; i < n; i++) if (smooth[i] < smooth[i - 1]) smooth[i] = smooth[i - 1];
    return new TimeMap(Float64Array.from(refT), smooth);
  }

  /** Referenzzeit → erwartete Schülerzeit */
  toStu(t: number): number {
    return interp(this.ref, this.stu, t);
  }

  /** Schülerzeit → passende Referenzzeit */
  toRef(t: number): number {
    return interp(this.stu, this.ref, t);
  }

  /** Lokales Tempoverhältnis (Schülersekunden pro Referenzsekunde) */
  slopeAt(t: number): number {
    const d = 0.5;
    const s = (this.toStu(t + d) - this.toStu(t - d)) / (2 * d);
    return s > 0.2 ? s : 1;
  }
}

/** Lineare Interpolation in einer monoton steigenden Stützstellenreihe, außen mit Steigung 1 fortgesetzt. */
function interp(xs: Float64Array, ys: Float64Array, x: number): number {
  const n = xs.length;
  if (!n) return x;
  if (x <= xs[0]) return ys[0] - (xs[0] - x);
  if (x >= xs[n - 1]) return ys[n - 1] + (x - xs[n - 1]);
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  const span = xs[hi] - xs[lo];
  const f = span > 0 ? (x - xs[lo]) / span : 0;
  return ys[lo] + f * (ys[hi] - ys[lo]);
}
