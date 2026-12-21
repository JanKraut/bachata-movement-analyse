/**
 * Takt-Auswertung: Landen die Schritte auf den Zählzeiten der Musik?
 *
 * Anders als beim Schrittvergleich wird hier nichts zeitlich angeglichen. Bewertet wird nur
 * der Zeitpunkt; ob ein Schritt fehlt oder falsch platziert ist, gehört nicht hierher.
 */
import type { BeatInfo } from './cycle';
import type { Exercise } from './exercises';
import { mirrorSteps } from './exercises';
import { countLabel, type Foot, type FootworkAnalysis, type StepKind } from './footwork';

/** Der Fuß gilt erst als aufgesetzt, wenn er fast steht: so viel später als der echte Kontakt (s) */
const LANDING_DELAY = 0.065;
/** Bis hierher gilt ein Schritt als genau auf dem Schlag (Bildrate und Tonversatz lassen nicht mehr zu) */
export const ON_BEAT = 0.08;

export interface TimedStep {
  /** Zeitpunkt des Aufsetzens im Video (s) */
  t: number;
  foot: Foot;
  kind: StepKind;
  /** Zählzeit, z. B. "4" oder "3&" */
  count: string;
  /** Abstand zum Schlag (s), positiv = zu spät */
  dt: number;
}

export interface CountTiming {
  count: string;
  n: number;
  mean: number;
}

export interface TimingFeedback {
  level: 'good' | 'warn' | 'bad' | 'info';
  text: string;
}

export interface TimingAnalysis {
  score: number;
  steps: TimedStep[];
  onBeat: number;
  /** Mittlerer Versatz (s), positiv = zu spät */
  mean: number;
  /** Wie viele Schläge neben der Musik begonnen wurde (0 = richtig, 2 = auf der 3) */
  countShift: number;
  /** Veränderung des Versatzes vom Anfang bis zum Ende (s), positiv = wird langsamer */
  drift: number;
  counts: CountTiming[];
  beatLen: number;
  feedback: TimingFeedback[];
}

export interface TimingOptions {
  startRight?: boolean;
  /** Ohne Einzähler ist nicht zu hören, ob ein tiefer Schlag die 1 oder die 5 ist: dann nicht bemängeln */
  oneOrFive?: boolean;
}

export class TimingError extends Error {}

export function analyzeTiming(stu: FootworkAnalysis, ex: Exercise, beat: BeatInfo, opts: TimingOptions = {}): TimingAnalysis {
  // Aus lückenhaft erkannten Bewegungen lässt sich kein Timing ablesen: lieber kein Ergebnis als ein falsches
  if (stu.clean.detectionRate < 0.85) {
    throw new TimingError(
      `Your body was only detected in ${Math.round(stu.clean.detectionRate * 100)}% of the video, which is not enough to judge your timing. Film your whole body including both feet, in good light.`,
    );
  }
  const beatLen = 60 / beat.bpm;
  const plan = (opts.startRight ? mirrorSteps(ex.steps) : ex.steps).filter((s) => s.kind !== 'weight');
  // Schritte vor der Musik (z. B. beim Einzählen zurechtrücken) zählen nicht
  const landed = stu.steps
    .map((s) => ({ ...s, t: s.t - LANDING_DELAY }))
    .filter((s) => s.t > beat.firstCountSec - 0.6 * beatLen);

  const align = (shift: number) => {
    const steps: TimedStep[] = [];
    let agree = 0;
    for (const s of landed) {
      const b = (s.t - beat.firstCountSec) / beatLen - shift;
      let near = Infinity;
      let same = false;
      for (const p of plan) {
        if (p.foot !== s.foot) continue;
        const d = b - p.beat - Math.round((b - p.beat) / ex.counts) * ex.counts;
        if (Math.abs(d) < Math.abs(near)) (near = d), (same = p.kind === s.kind);
      }
      if (Math.abs(near) > 0.6) continue;
      agree += (same ? 1 : 0.4) * (1 - 0.6 * Math.abs(near));
      const dt = near * beatLen;
      steps.push({ t: s.t, foot: s.foot, kind: s.kind, dt, count: countLabel(s.t - dt, beat.firstCountSec, beatLen) });
    }
    return { shift, steps, agree };
  };

  let best = align(0);
  // Ein anderer Startschlag muss deutlich besser passen
  for (const k of [1, -1, 2, -2, 3, -3, 4]) {
    const a = align(k);
    if (a.agree > best.agree * 1.1 + 0.5) best = a;
  }
  if (opts.oneOrFive && Math.abs(best.shift) === 4) {
    return analyzeTiming(stu, ex, { ...beat, firstCountSec: beat.firstCountSec + 4 * beatLen }, { ...opts, oneOrFive: false });
  }
  const { steps, shift } = best;
  if (steps.length < 6 || steps.length < 0.75 * landed.length) {
    throw new TimingError(
      'Your steps do not fit this exercise and beat. Check the exercise, the tempo and where the first “1” is.',
    );
  }

  const dts = steps.map((s) => s.dt);
  const mean = median(dts);
  const drift = slope(steps.map((s) => s.t), dts) * (steps[steps.length - 1].t - steps[0].t);
  const zero = Math.max(0.16, 0.45 * beatLen);
  const each = dts.map((d) => clamp01(1 - (Math.abs(d) - ON_BEAT) / (zero - ON_BEAT)));
  const quality = (100 * each.reduce((a, b) => a + b, 0)) / each.length;

  const byCount = new Map<string, number[]>();
  for (const s of steps) byCount.set(s.count, [...(byCount.get(s.count) ?? []), s.dt]);
  const counts = [...byCount]
    .map(([count, v]) => ({ count, n: v.length, mean: v.reduce((a, b) => a + b, 0) / v.length }))
    .sort((a, b) => order(a.count) - order(b.count));

  const out: TimingAnalysis = {
    // Im Takt, aber auf der falschen Zählzeit: höchstens 60 %
    score: shift ? Math.min(60, quality) : quality,
    steps,
    onBeat: dts.filter((d) => Math.abs(d) <= ON_BEAT).length,
    mean,
    countShift: shift,
    drift,
    counts,
    beatLen,
    feedback: [],
  };
  out.feedback = buildFeedback(out);
  return out;
}

/** Wichtigstes zuerst: Die Oberfläche hebt nur den ersten Hinweis hervor. */
function buildFeedback(a: TimingAnalysis): TimingFeedback[] {
  const out: TimingFeedback[] = [];
  const s = (v: number) => `${Math.abs(v).toFixed(2)} s`;
  if (Math.abs(a.countShift) === 4) {
    out.push({
      level: 'bad',
      text: 'You are half a pattern off: your “1” falls on count 5 of the music. If you started with the other foot on purpose, change “Start with the right foot”. Otherwise wait for the next “1”.',
    });
  } else if (a.countShift) {
    const on = (((a.countShift % 8) + 8) % 8) + 1;
    out.push({
      level: 'bad',
      text: `You start the pattern on count ${on} instead of count 1. Listen for the low drum: it marks 1 and 5. The higher drum marks 4 and 8, that is where the tap goes.`,
    });
  }
  const drifting = Math.abs(a.drift) > Math.max(0.12, 0.25 * a.beatLen);
  if (drifting) {
    out.push({
      level: 'warn',
      text: a.drift < 0
        ? `You get faster than the music: by the end you are ${s(a.drift)} further ahead than at the start. Listen again at every “1”.`
        : `You fall behind the music: by the end you are ${s(a.drift)} later than at the start. Take smaller steps so you keep up.`,
    });
  }
  const off = Math.abs(a.mean) > ON_BEAT;
  if (off && !drifting) {
    out.push({
      level: Math.abs(a.mean) > 0.25 * a.beatLen ? 'bad' : 'warn',
      text: a.mean < 0
        ? `You step about ${s(a.mean)} before the beat. Wait for the drum, then put your foot down.`
        : `You step about ${s(a.mean)} after the beat. Start moving your foot a little earlier so that it lands on the drum.`,
    });
  }
  // Zählzeiten, die aus der Reihe fallen (z. B. beide Taps auf 4 und 8), zusammen nennen
  const rel = (c: CountTiming) => c.mean - a.mean;
  const odd = a.counts.filter((c) => c.n >= 2 && Math.abs(rel(c)) > 0.09).sort((x, y) => Math.abs(rel(y)) - Math.abs(rel(x)));
  if (odd.length && !drifting) {
    const early = rel(odd[0]) < 0;
    const same = odd.filter((c) => rel(c) < 0 === early).sort((x, y) => order(x.count) - order(y.count));
    const names = same.map((c) => c.count);
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
    const by = same.reduce((v, c) => v + rel(c), 0) / same.length;
    out.push({
      level: 'warn',
      text: `${names.length > 1 ? 'Counts' : 'Count'} ${list}: usually ${s(by)} ${early ? 'earlier' : 'later'} than your other steps. ${
        early ? 'Give the count before its full time.' : 'Get your weight over the standing leg sooner, so this foot is free.'
      }`,
    });
  }
  if (!out.length) {
    out.push(
      a.score >= 85
        ? { level: 'good', text: 'You are on the beat. Try it a little faster, or with a real song.' }
        : { level: 'warn', text: 'Your steps are uneven: some early, some late. Dance it slower and count out loud.' },
    );
  }
  return out;
}

const order = (c: string) => parseInt(c, 10) + (c.endsWith('&') ? 0.5 : 0);
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function median(a: number[]): number {
  const v = [...a].sort((x, y) => x - y);
  return (v[Math.floor((v.length - 1) / 2)] + v[Math.ceil((v.length - 1) / 2)]) / 2;
}

/** Steigung der Ausgleichsgeraden */
function slope(x: number[], y: number[]): number {
  const mx = x.reduce((a, b) => a + b, 0) / x.length;
  const my = y.reduce((a, b) => a + b, 0) / y.length;
  let xy = 0;
  let xx = 0;
  x.forEach((v, i) => {
    xy += (v - mx) * (y[i] - my);
    xx += (v - mx) ** 2;
  });
  return xx ? xy / xx : 0;
}
