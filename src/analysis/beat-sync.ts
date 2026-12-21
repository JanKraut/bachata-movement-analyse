/**
 * Findet den Übungs-Beat der App in der Tonspur eines Videos und damit die erste „1“.
 *
 * Der bekannte Beat und die Aufnahme werden in wenige Frequenzbänder zerlegt. Verglichen
 * werden nur die Anschläge, damit Raumklang und Lautstärke wenig stören. Die beste
 * Verschiebung zwischen beiden ist der Startpunkt.
 */
import { COUNT_IN, renderPracticeBeat } from '../audio/practice-beat';

/** Abtastrate, mit der die Tonspur ausgewertet wird */
export const AUDIO_RATE = 16000;
const HOP = 160; // 10 ms
const HOP_SEC = HOP / AUDIO_RATE;
const BANDS = [210, 270, 400, 520, 6500];
/** Ab dieser Übereinstimmung gilt der Beat als gefunden */
export const MIN_MATCH = 0.3;

export interface BeatMatch {
  firstCountSec: number;
  /** Übereinstimmung 0..1 */
  match: number;
  /**
   * Einzähler gehört? Ohne ihn klingen 1 und 5 gleich, die „1“ kann dann auch die „5“ sein.
   */
  countInHeard: boolean;
}

export function findPracticeBeat(pcm: Float32Array, bpm: number, counts = 32): BeatMatch {
  const tpl = onsets(renderPracticeBeat(bpm, counts, AUDIO_RATE));
  const rec = onsets(pcm);
  const n = tpl[0].length;
  const m = rec[0].length;
  const beat = 60 / bpm / HOP_SEC;
  // Mindestens 8 Schläge müssen im Video zu hören sein
  const need = Math.min(m, Math.round(8 * beat));
  const lo = need - n;
  const hi = m - need;
  const score = new Float64Array(Math.max(0, hi - lo + 1));
  for (let lag = lo; lag <= hi; lag++) {
    const a = Math.max(0, -lag);
    const b = Math.min(n, m - lag);
    // Kurze Überlappungen leicht abwerten, sonst gewinnt ein zufällig passendes Stück am Rand
    score[lag - lo] = correlate(tpl, rec, a, b, lag) * ((b - a) / n) ** 0.25;
  }
  let best = 0;
  for (let i = 1; i < score.length; i++) if (score[i] > score[best]) best = i;
  let lag = best + lo;

  // Der Beat wiederholt sich alle 4 Schläge. Wo er anfängt, verrät die Güira: Sie spielt ab der
  // „1“ auf jeder Achtel, beim Einzählen schweigt sie. Also die Stelle suchen, an der sie einsetzt.
  const guira = rec[BANDS.length - 1];
  const hit = (at: number) => {
    const i = Math.round(at);
    if (i < 2 || i + 2 >= m) return NaN;
    return Math.max(guira[i - 2], guira[i - 1], guira[i], guira[i + 1], guira[i + 2]);
  };
  const level = (one: number, from: number, to: number) => {
    const v: number[] = [];
    for (let e = from; e < to; e++) v.push(hit(one + (e / 2) * beat));
    const ok = v.filter(Number.isFinite);
    return ok.length >= COUNT_IN ? ok.reduce((x, y) => x + y, 0) / ok.length : NaN;
  };
  let countInHeard = false;
  let bestRise = 0;
  const found = lag;
  for (let k = -10; k <= 10; k++) {
    const l = found + Math.round(k * 4 * beat);
    if (l < lo || l > hi || score[l - lo] < 0.6 * score[best]) continue;
    const one = l + COUNT_IN * beat;
    const after = level(one, 0, 4 * COUNT_IN);
    const before = level(one, -2 * COUNT_IN, 0);
    if (!(after > 0.5) || !(before < 0.4 * after) || after - before <= bestRise) continue;
    bestRise = after - before;
    countInHeard = true;
    lag = l;
  }
  return { firstCountSec: lag * HOP_SEC + (COUNT_IN * 60) / bpm, match: score[best] ?? 0, countInHeard };
}

/** Übereinstimmung von tpl[a..b) mit rec, um `lag` verschoben (−1..1) */
function correlate(tpl: Float32Array[], rec: Float32Array[], a: number, b: number, lag: number): number {
  let xy = 0;
  let xx = 0;
  let yy = 0;
  for (let k = 0; k < BANDS.length; k++) {
    const x = tpl[k];
    const y = rec[k];
    for (let i = a; i < b; i++) {
      const u = x[i];
      const v = y[i + lag];
      xy += u * v;
      xx += u * u;
      yy += v * v;
    }
  }
  return xx && yy ? xy / Math.sqrt(xx * yy) : 0;
}

/** Anschläge je Band: Anstieg des Pegels, mittelwertfrei und auf gleiche Stärke gebracht. */
function onsets(pcm: Float32Array): Float32Array[] {
  const n = Math.max(1, Math.floor(pcm.length / HOP));
  const bands = BANDS.map((f) => {
    const y = bandpass(pcm, f, f > 5000 ? 1 : 5);
    const level = new Float32Array(n);
    let top = 0;
    for (let i = 0; i < n; i++) {
      let e = 0;
      for (let k = i * HOP; k < Math.min(y.length, (i + 1) * HOP); k++) e += y[k] * y[k];
      level[i] = Math.sqrt(e / HOP);
      top = Math.max(top, level[i]);
    }
    const out = new Float32Array(n);
    let mean = 0;
    for (let i = 2; i < n; i++) {
      out[i] = Math.max(0, Math.sqrt(level[i]) - Math.sqrt(Math.max(level[i - 1], level[i - 2])));
      mean += out[i] / n;
    }
    let sd = 0;
    for (let i = 0; i < n; i++) sd += (out[i] - mean) ** 2 / n;
    sd = Math.sqrt(sd);
    return top > 1e-5 && sd > 0 ? out.map((v) => Math.min(6, (v - mean) / sd)) : out.fill(0);
  });
  // Jeder Trommelschlag ist kurz in allen Bändern zu hören. Erst der Unterschied zwischen den
  // Tonhöhen verrät, welcher Schlag es war (tief auf 1 und 5, hoch auf 4 und 8).
  const drums = bands.slice(0, 4);
  for (let i = 0; i < n; i++) {
    const avg = drums.reduce((a, b) => a + b[i], 0) / drums.length;
    for (const b of drums) b[i] = 1.5 * (b[i] - avg) + 0.3 * avg;
  }
  return bands;
}

function bandpass(x: Float32Array, freq: number, q: number): Float32Array {
  const w = (2 * Math.PI * freq) / AUDIO_RATE;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const a1 = (-2 * Math.cos(w)) / a0;
  const a2 = (1 - alpha) / a0;
  const out = new Float32Array(x.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = b0 * (x[i] - x2) - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = y;
    out[i] = y;
  }
  return out;
}
