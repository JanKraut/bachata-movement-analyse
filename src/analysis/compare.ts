import { alignShift, BINS, buildProfile, roll, type BeatInfo, type CycleProfile } from './cycle';
import { computeFeatures, type FeatureSeries } from './features';
import { cleanTrack, type CleanTrack } from './signal';
import type { FeatureKey, PoseTrack } from './types';

export interface FeatureDef {
  key: FeatureKey;
  label: string;
  unit: string;
  /** Faktor für die Anzeige (z. B. 100 für Prozent) */
  scale: number;
  weight: number;
  /** Mindesttoleranz in Rohwerten, falls die Referenz kaum streut */
  absTol: number;
  /** Pro Seite (links/rechts) mit Spitzenwerten auswerten */
  sideAware: boolean;
}

export const FEATURES: FeatureDef[] = [
  { key: 'hipTilt', label: 'Hip tilt', unit: '°', scale: 1, weight: 0.35, absTol: 1.2, sideAware: true },
  { key: 'hipShift', label: 'Weight shift (hip over standing leg)', unit: '% torso', scale: 100, weight: 0.3, absTol: 0.03, sideAware: true },
  { key: 'shoulderTilt', label: 'Upper body still (shoulder line)', unit: '°', scale: 1, weight: 0.2, absTol: 1.2, sideAware: false },
  { key: 'kneeBendL', label: 'Knee bend left', unit: '°', scale: 1, weight: 0.075, absTol: 4, sideAware: false },
  { key: 'kneeBendR', label: 'Knee bend right', unit: '°', scale: 1, weight: 0.075, absTol: 4, sideAware: false },
];

export interface TrackAnalysis {
  track: PoseTrack;
  clean: CleanTrack;
  features: FeatureSeries;
  profile: CycleProfile;
}

export function analyzeTrack(track: PoseTrack, beat?: BeatInfo): TrackAnalysis {
  const clean = cleanTrack(track);
  const validCount = clean.valid.reduce((a, b) => a + b, 0);
  if (validCount < track.fps * 3) {
    throw new Error(
      'Too few frames with the full body detected. Is your whole body (including feet) in frame and well lit?',
    );
  }
  const features = computeFeatures(clean, track.view);
  const profile = buildProfile(features, beat);
  return { track, clean, features, profile };
}

export interface SidePeak {
  ref: number;
  stu: number;
  /** stu / ref; negativ = Bewegung in die falsche Richtung */
  ratio: number;
}

export interface FeatureResult {
  def: FeatureDef;
  score: number;
  scoreLeft: number;
  scoreRight: number;
  refMean: Float64Array;
  refStd: Float64Array;
  /** Schüler-Kurve, phasengleich zur Referenz verschoben */
  stu: Float64Array;
  /** Bewertung je Phasen-Bin (0..1) */
  binScore: Float64Array;
  /** Spannweite (max − min) im Zyklus */
  refRange: number;
  stuRange: number;
  peakLeft?: SidePeak;
  peakRight?: SidePeak;
}

export type FeedbackLevel = 'good' | 'warn' | 'bad' | 'info';
export interface Feedback {
  level: FeedbackLevel;
  text: string;
}

export interface Comparison {
  overall: number;
  left: number;
  right: number;
  features: FeatureResult[];
  /** 1 = Bin gehört zur linken Seite (Hüfte über linkem Bein) */
  leftMask: Uint8Array;
  /** Zyklische Verschiebung: stu-Bin = ref-Bin + shift */
  shift: number;
  feedback: Feedback[];
  warnings: string[];
}

export function compare(ref: TrackAnalysis, stu: TrackAnalysis): Comparison {
  const shift = alignShift(ref.profile, stu.profile);
  const shiftRef = ref.profile.mean.hipShift;
  const center = avg(shiftRef);
  const leftMask = new Uint8Array(BINS);
  for (let b = 0; b < BINS; b++) leftMask[b] = shiftRef[b] > center ? 1 : 0;

  const features: FeatureResult[] = FEATURES.map((def) => {
    const refMean = ref.profile.mean[def.key];
    const refStd = ref.profile.std[def.key];
    const stuCurve = roll(stu.profile.mean[def.key], shift);
    const refRange = range(refMean);
    const stuRange = range(stuCurve);
    const floor = Math.max(def.absTol, 0.08 * refRange);
    const binScore = new Float64Array(BINS);
    for (let b = 0; b < BINS; b++) {
      const tol = Math.max(refStd[b], floor);
      const z = Math.abs(stuCurve[b] - refMean[b]) / tol;
      // innerhalb 1× Toleranz = 100 %, ab 2× Toleranz = 0 %
      binScore[b] = clamp01(2 - z);
    }
    const res: FeatureResult = {
      def,
      score: 100 * avg(binScore),
      scoreLeft: 100 * avgMasked(binScore, leftMask, 1),
      scoreRight: 100 * avgMasked(binScore, leftMask, 0),
      refMean,
      refStd,
      stu: stuCurve,
      binScore,
      refRange,
      stuRange,
    };
    if (def.sideAware) {
      res.peakLeft = sidePeak(refMean, stuCurve, leftMask, 1);
      res.peakRight = sidePeak(refMean, stuCurve, leftMask, 0);
    }
    return res;
  });

  const wsum = FEATURES.reduce((a, f) => a + f.weight, 0);
  const weighted = (sel: (f: FeatureResult) => number) =>
    features.reduce((a, f) => a + f.def.weight * sel(f), 0) / wsum;

  const cmp: Comparison = {
    overall: weighted((f) => f.score),
    left: weighted((f) => f.scoreLeft),
    right: weighted((f) => f.scoreRight),
    features,
    leftMask,
    shift,
    feedback: [],
    warnings: [...qualityWarnings('Reference', ref), ...qualityWarnings('Your video', stu)],
  };
  cmp.feedback = buildFeedback(cmp, ref, stu);
  return cmp;
}

function sidePeak(ref: Float64Array, stu: Float64Array, mask: Uint8Array, side: 0 | 1): SidePeak {
  let bi = -1;
  for (let b = 0; b < BINS; b++) {
    if (mask[b] !== side) continue;
    if (bi < 0 || Math.abs(ref[b]) > Math.abs(ref[bi])) bi = b;
  }
  if (bi < 0) return { ref: 0, stu: 0, ratio: 1 };
  const refPeak = ref[bi];
  let stuPeak = refPeak >= 0 ? -Infinity : Infinity;
  for (let b = 0; b < BINS; b++) {
    if (mask[b] !== side) continue;
    stuPeak = refPeak >= 0 ? Math.max(stuPeak, stu[b]) : Math.min(stuPeak, stu[b]);
  }
  return { ref: refPeak, stu: stuPeak, ratio: Math.abs(refPeak) > 1e-9 ? stuPeak / refPeak : 1 };
}

const SIDE_NAME = { 1: 'left', 0: 'right' } as const;

function buildFeedback(c: Comparison, ref: TrackAnalysis, stu: TrackAnalysis): Feedback[] {
  const out: Feedback[] = [];
  const f = (key: FeatureKey) => c.features.find((x) => x.def.key === key)!;
  const fmt = (v: number, d = 1) => v.toFixed(d);


  const tilt = f('hipTilt');
  for (const side of [1, 0] as const) {
    const p = side ? tilt.peakLeft! : tilt.peakRight!;
    const s = SIDE_NAME[side];
    if (Math.abs(p.ref) < 1) continue;
    if (p.ratio < 0) {
      out.push({ level: 'bad', text: `On the ${s} side your hip tilts in the wrong direction (${fmt(p.stu)}° instead of ${fmt(p.ref)}°).` });
    } else if (p.ratio < 0.6) {
      out.push({ level: p.ratio < 0.35 ? 'bad' : 'warn', text: `On the ${s} side your hip tilts too little: ${fmt(Math.abs(p.stu))}° instead of ${fmt(Math.abs(p.ref))}°. Let the hip rise more clearly there.` });
    } else if (p.ratio > 1.6) {
      out.push({ level: 'warn', text: `On the ${s} side your hip tilts more than in the reference (${fmt(Math.abs(p.stu))}° instead of ${fmt(Math.abs(p.ref))}°).` });
    }
  }

  const shift = f('hipShift');
  for (const side of [1, 0] as const) {
    const p = side ? shift.peakLeft! : shift.peakRight!;
    const s = SIDE_NAME[side];
    if (Math.abs(p.ref) < 0.03) continue;
    if (p.ratio < 0.6) {
      out.push({ level: 'warn', text: `On the ${s} side, shift your weight further over the standing leg (hip moves sideways ${fmt(p.stu * 100, 0)}% instead of ${fmt(p.ref * 100, 0)}% of torso length).` });
    } else if (p.ratio > 1.7) {
      out.push({ level: 'info', text: `On the ${s} side you push your hip out further than the reference.` });
    }
  }

  const sh = f('shoulderTilt');
  if (sh.stuRange > sh.refRange * 1.5 + 2) {
    out.push({ level: 'warn', text: `Your upper body tilts along (shoulder line sways by ${fmt(sh.stuRange)}° instead of ${fmt(sh.refRange)}°). Keep your shoulders still and move only your hips.` });
  }

  const kneeL = f('kneeBendL');
  const kneeR = f('kneeBendR');
  const kneeDiff = (avg(kneeL.stu) + avg(kneeR.stu) - avg(kneeL.refMean) - avg(kneeR.refMean)) / 2;
  if (kneeDiff < -8) out.push({ level: 'warn', text: `Your knees are straighter than in the reference (≈ ${fmt(-kneeDiff, 0)}° less bend). Keep your knees more relaxed.` });
  if (kneeDiff > 12) out.push({ level: 'info', text: `You bend your knees more than the reference (≈ ${fmt(kneeDiff, 0)}° more bend).` });

  if (Math.abs(c.left - c.right) >= 15) {
    const weak = c.left < c.right ? 'left' : 'right';
    out.push({ level: 'warn', text: `Your ${weak} side is clearly weaker (left ${fmt(c.left, 0)}%, right ${fmt(c.right, 0)}%). Practice this side specifically.` });
  }

  const bpmRef = (8 * 60) / ref.profile.period;
  const bpmStu = (8 * 60) / stu.profile.period;
  if (Math.abs(bpmStu / bpmRef - 1) > 0.12) {
    out.push({ level: 'info', text: `Your tempo (≈ ${fmt(bpmStu, 0)} BPM) differs from the reference (≈ ${fmt(bpmRef, 0)} BPM). This is compensated for the comparison.` });
  }

  const problems = out.some((x) => x.level === 'bad' || x.level === 'warn');
  if (!problems && c.overall >= 85) {
    out.unshift({ level: 'good', text: 'Very good! Your movement closely matches the reference.' });
  } else if (!problems) {
    out.unshift({ level: 'good', text: 'Good! No major deviation found. The curves below show the finer details.' });
  }
  return out;
}

function qualityWarnings(name: string, a: TrackAnalysis): string[] {
  const w: string[] = [];
  if (a.clean.detectionRate < 0.85) {
    w.push(`${name}: person detected in only ${Math.round(a.clean.detectionRate * 100)}% of frames.`);
  }
  if (a.clean.meanVisibility < 0.6) {
    w.push(`${name}: body points poorly visible. Whole body in frame? Tight-fitting clothes, good lighting?`);
  }
  if (!a.profile.fromBeat && a.profile.confidence < 0.4) {
    w.push(`${name}: the movement cycle is irregular, so cycle detection is uncertain.`);
  }
  return w;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
function avg(a: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return a.length ? s / a.length : 0;
}
function avgMasked(a: Float64Array, mask: Uint8Array, val: number): number {
  let s = 0;
  let c = 0;
  for (let i = 0; i < a.length; i++) if (mask[i] === val) (s += a[i]), c++;
  return c ? s / c : 0;
}
function range(a: Float64Array): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of a) (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
  return hi - lo;
}
