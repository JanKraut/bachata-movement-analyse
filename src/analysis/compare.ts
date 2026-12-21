import { alignShift, BINS, buildProfile, roll, type BeatInfo, type CycleProfile } from './cycle';
import { computeFeatures, type FeatureSeries } from './features';
import { cameraRoll, levelTrack } from './level';
import { cleanTrack, type CleanTrack } from './signal';
import { viewFamily, type FeatureKey, type PoseTrack, type ViewFamily } from './types';

export interface FeatureDef {
  key: FeatureKey;
  label: string;
  /** Kurzname für die Anzeige im Overlay */
  short: string;
  unit: string;
  /** Faktor für die Anzeige (z. B. 100 für Prozent) */
  scale: number;
  weight: number;
  /** Mindesttoleranz in Rohwerten, falls die Referenz kaum streut */
  absTol: number;
  /** Pro Seite (links/rechts) mit Spitzenwerten auswerten */
  sideAware: boolean;
}

/** Front- und Rückenansicht */
export const FEATURES: FeatureDef[] = [
  { key: 'hipTilt', label: 'Hip tilt', short: 'hip tilt', unit: '°', scale: 1, weight: 0.35, absTol: 1.2, sideAware: true },
  { key: 'hipShift', label: 'Weight shift (hip over standing leg)', short: 'weight shift', unit: '% torso', scale: 100, weight: 0.3, absTol: 0.03, sideAware: true },
  { key: 'shoulderTilt', label: 'Upper body still (shoulder line)', short: 'upper body', unit: '°', scale: 1, weight: 0.2, absTol: 1.2, sideAware: false },
  { key: 'kneeBendL', label: 'Knee bend left', short: 'knee bend', unit: '°', scale: 1, weight: 0.075, absTol: 4, sideAware: false },
  { key: 'kneeBendR', label: 'Knee bend right', short: 'knee bend', unit: '°', scale: 1, weight: 0.075, absTol: 4, sideAware: false },
];

/** Seitenansicht: Knie, Auf und Ab, Haltung. Links/rechts ist von der Seite nicht unterscheidbar. */
export const SIDE_FEATURES: FeatureDef[] = [
  { key: 'kneeBend', label: 'Knee bend (both knees)', short: 'knee bend', unit: '°', scale: 1, weight: 0.45, absTol: 4, sideAware: false },
  { key: 'bounce', label: 'Bounce (hip height)', short: 'bounce', unit: '% torso', scale: 100, weight: 0.3, absTol: 0.005, sideAware: false },
  { key: 'lean', label: 'Posture (upper body lean)', short: 'posture', unit: '°', scale: 1, weight: 0.25, absTol: 2, sideAware: false },
];

export const featuresFor = (f: ViewFamily): FeatureDef[] => (f === 'side' ? SIDE_FEATURES : FEATURES);

export interface TrackAnalysis {
  track: PoseTrack;
  clean: CleanTrack;
  features: FeatureSeries;
  profile: CycleProfile;
  /** Schräg gestellte Kamera in Grad (nur Front/Rücken), in den Merkmalen bereits herausgerechnet */
  roll: number;
}

export function analyzeTrack(track: PoseTrack, beat?: BeatInfo): TrackAnalysis {
  const clean = cleanTrack(track);
  const validCount = clean.valid.reduce((a, b) => a + b, 0);
  if (validCount < track.fps * 3) {
    throw new Error(
      'Too few frames with the full body detected. Is your whole body (including feet) in frame and well lit?',
    );
  }
  const family = viewFamily(track.view);
  const roll = family === 'frontal' ? cameraRoll(clean) : 0;
  const raw = computeFeatures(clean, track.view);
  // Merkmale aus dem begradigten Bild. Die Ankerpunkte des Overlays bleiben im Originalbild,
  // damit das Skelett auf dem Video liegt.
  const features = roll
    ? { ...computeFeatures(levelTrack(clean, roll), track.view), anchorX: raw.anchorX, anchorY: raw.anchorY }
    : raw;
  const profile = buildProfile(features, beat, family);
  return { track, clean, features, profile, roll };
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
  family: ViewFamily;
  /** false in der Seitenansicht: keine Auswertung nach linker/rechter Seite */
  sides: boolean;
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
  const family = ref.profile.family;
  if (stu.profile.family !== family) {
    throw new Error(
      family === 'side'
        ? 'The reference is a side view, but your video is not. Please film your video from the side as well and choose “Side” as the view.'
        : 'Your video is a side view, but the reference is not. Please use the same kind of view (front/back or side) for both videos.',
    );
  }
  const sides = family === 'frontal';
  const defs = featuresFor(family);
  const shift = alignShift(ref.profile, stu.profile);
  const leftMask = new Uint8Array(BINS);
  if (sides) {
    const shiftRef = ref.profile.mean.hipShift;
    const center = avg(shiftRef);
    for (let b = 0; b < BINS; b++) leftMask[b] = shiftRef[b] > center ? 1 : 0;
  }

  const features: FeatureResult[] = defs.map((def) => {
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
      scoreLeft: sides ? 100 * avgMasked(binScore, leftMask, 1) : 100 * avg(binScore),
      scoreRight: sides ? 100 * avgMasked(binScore, leftMask, 0) : 100 * avg(binScore),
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

  const wsum = defs.reduce((a, f) => a + f.weight, 0);
  const weighted = (sel: (f: FeatureResult) => number) =>
    features.reduce((a, f) => a + f.def.weight * sel(f), 0) / wsum;
  const overall = weighted((f) => f.score);

  const cmp: Comparison = {
    family,
    sides,
    overall,
    left: sides ? weighted((f) => f.scoreLeft) : overall,
    right: sides ? weighted((f) => f.scoreRight) : overall,
    features,
    leftMask,
    shift,
    feedback: [],
    warnings: [...qualityWarnings('Reference', ref), ...qualityWarnings('Your video', stu)],
  };
  cmp.feedback = sides ? buildFeedback(cmp, ref, stu) : buildSideFeedback(cmp, ref, stu);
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
  // Von vorn ist die Kniebeugung nur geschätzt: der Hinweis auf die Seitenansicht hilft weiter.
  const est = ' Seen from the front this is an estimate; a side view measures it exactly.';
  if (kneeDiff < -8) out.push({ level: 'warn', text: `Your knees are straighter than in the reference (≈ ${fmt(-kneeDiff, 0)}° less bend). Keep your knees more relaxed.${est}` });
  if (kneeDiff > 12) out.push({ level: 'info', text: `You bend your knees more than the reference (≈ ${fmt(kneeDiff, 0)}° more bend).${est}` });

  if (Math.abs(c.left - c.right) >= 15) {
    const weak = c.left < c.right ? 'left' : 'right';
    out.push({ level: 'warn', text: `Your ${weak} side is clearly weaker (left ${fmt(c.left, 0)}%, right ${fmt(c.right, 0)}%). Practice this side specifically.` });
  }

  return finishFeedback(out, c, ref, stu);
}

/** Wie viel ein Merkmal zum fehlenden Score beiträgt */
const lost = (f: FeatureResult) => f.def.weight * (100 - f.score);

/** Tempo-Hinweis und Lob, gemeinsam für alle Ansichten. */
function finishFeedback(out: Feedback[], c: Comparison, ref: TrackAnalysis, stu: TrackAnalysis): Feedback[] {
  const bpmRef = (8 * 60) / ref.profile.period;
  const bpmStu = (8 * 60) / stu.profile.period;
  if (Math.abs(bpmStu / bpmRef - 1) > 0.12) {
    out.push({ level: 'info', text: `Your tempo (≈ ${bpmStu.toFixed(0)} BPM) differs from the reference (≈ ${bpmRef.toFixed(0)} BPM). This is compensated for the comparison.` });
  }

  const problems = out.some((x) => x.level === 'bad' || x.level === 'warn');
  if (!problems && c.overall >= 85) {
    out.unshift({ level: 'good', text: 'Very good! Your movement closely matches the reference.' });
  } else if (!problems && c.overall >= 70) {
    out.unshift({ level: 'good', text: 'Good! No major deviation found. The curves below show the finer details.' });
  } else if (!problems) {
    // Keine Regel greift, der Score ist trotzdem niedrig: nicht loben, sondern sagen, woran es liegt.
    const weakest = c.features.reduce((a, b) => (lost(b) > lost(a) ? b : a));
    out.unshift({
      level: 'warn',
      text: `No single big mistake stands out, but your movement differs from the reference overall. The biggest difference: ${weakest.def.short} (${weakest.score.toFixed(0)}%). See its curve below.`,
    });
  }
  return out;
}

/** Seitenansicht: Kniebeugung, Auf und Ab der Hüfte, Oberkörperhaltung. */
function buildSideFeedback(c: Comparison, ref: TrackAnalysis, stu: TrackAnalysis): Feedback[] {
  const out: Feedback[] = [];
  const f = (key: FeatureKey) => c.features.find((x) => x.def.key === key)!;
  const fmt = (v: number) => v.toFixed(0);

  // Knie: Grundbeugung und wie tief in den Schritt gegangen wird
  const knee = f('kneeBend');
  const kRef = avg(knee.refMean);
  const kStu = avg(knee.stu);
  const kDiff = kStu - kRef;
  if (kDiff < -6) {
    out.push({ level: kDiff < -15 ? 'bad' : 'warn', text: `Your knees are straighter than the teacher's: on average ${fmt(kStu)}° bend instead of ${fmt(kRef)}°. Keep your knees soft and sink into each step.` });
  } else if (kDiff > 10) {
    out.push({ level: 'warn', text: `You bend your knees more than the teacher: on average ${fmt(kStu)}° instead of ${fmt(kRef)}°. Stand a little taller.` });
  }
  const kMaxRef = max(knee.refMean);
  const kMaxStu = max(knee.stu);
  if (kMaxRef - kRef > 5 && kMaxStu - kStu < 0.5 * (kMaxRef - kRef)) {
    out.push({ level: 'warn', text: `Your knees hardly bend more on the steps (up to ${fmt(kMaxStu)}° instead of ${fmt(kMaxRef)}°). Bend into each step and straighten slightly in between.` });
  }

  // Auf und Ab: Spannweite der Hüfthöhe
  const b = f('bounce');
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  if (b.refRange > 0.02 && b.stuRange < 0.6 * b.refRange) {
    out.push({ level: 'warn', text: `Your movement is flatter than the teacher's: your hips go up and down by ${pct(b.stuRange)} of your torso length instead of ${pct(b.refRange)}. Use your knees to go down into each step.` });
  } else if (b.stuRange > 1.6 * b.refRange + 0.02) {
    out.push({ level: 'warn', text: `You bounce more than the teacher: your hips go up and down by ${pct(b.stuRange)} of your torso length instead of ${pct(b.refRange)}. Keep your hip height steadier.` });
  }

  // Haltung: mittlere Neigung und Schaukeln des Oberkörpers
  const lean = f('lean');
  const lRef = avg(lean.refMean);
  const lStu = avg(lean.stu);
  const dir = (v: number) => (v >= 0 ? 'forward' : 'back');
  const lDiff = lStu - lRef;
  if (Math.abs(lDiff) > 5) {
    out.push({
      level: Math.abs(lDiff) > 12 ? 'bad' : 'warn',
      text: `You lean ${dir(lDiff)} more than the teacher (upper body ${fmt(Math.abs(lStu))}° ${dir(lStu)} instead of ${fmt(Math.abs(lRef))}° ${dir(lRef)}). ${lDiff > 0 ? 'Stand tall with your chest up.' : 'Keep your weight over the balls of your feet.'}`,
    });
  }
  if (lean.stuRange > 1.5 * lean.refRange + 3) {
    out.push({ level: 'warn', text: `Your upper body rocks forward and back (${fmt(lean.stuRange)}° instead of ${fmt(lean.refRange)}°). Keep your upper body steady while your legs move.` });
  }

  return finishFeedback(out, c, ref, stu);
}

function qualityWarnings(name: string, a: TrackAnalysis): string[] {
  const w: string[] = [];
  if (a.clean.detectionRate < 0.85) {
    w.push(`${name}: person detected in only ${Math.round(a.clean.detectionRate * 100)}% of frames.`);
  }
  if (a.clean.meanVisibility < 0.6) {
    w.push(`${name}: body points poorly visible. Whole body in frame? Tight-fitting clothes, good lighting?`);
  }
  if (Math.abs(a.roll) >= 2) {
    w.push(`${name}: the camera was tilted by about ${Math.abs(a.roll).toFixed(0)}°. This was corrected; a level camera is more accurate.`);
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
function max(a: Float64Array): number {
  let hi = -Infinity;
  for (const v of a) hi = Math.max(hi, v);
  return hi;
}
function range(a: Float64Array): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of a) (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
  return hi - lo;
}
