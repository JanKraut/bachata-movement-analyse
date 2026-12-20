import type { CleanTrack } from './signal';
import { LM, viewFamily, type FeatureKey, type View } from './types';

/**
 * Merkmale pro Frame, im Bezugssystem des Tänzers.
 *
 * Front-/Rückenansicht: +X = Richtung der linken Körperseite des Tänzers, +Y = oben.
 * So sind Front- und Rückenansicht direkt vergleichbar.
 *
 * Seitenansicht: +X = Blickrichtung des Tänzers. Links/rechts ist von der Seite nicht
 * zuverlässig unterscheidbar, deshalb gibt es dort nur seitenunabhängige Merkmale.
 */
export interface FeatureSeries {
  t: Float64Array;
  /** Neigung der Hüftlinie in Grad, positiv = linke Hüfte höher (Front/Rücken) */
  hipTilt: Float64Array;
  /** Hüftmitte relativ zur Mitte zwischen den Füßen, in Rumpflängen, positiv = nach links (Front/Rücken) */
  hipShift: Float64Array;
  /** Neigung der Schulterlinie in Grad, positiv = linke Schulter höher (Front/Rücken) */
  shoulderTilt: Float64Array;
  /** Kniebeugung links/rechts in Grad (0 = gestreckt), wenn möglich in 3D geschätzt (Front/Rücken) */
  kneeBendL: Float64Array;
  kneeBendR: Float64Array;
  /** Kniebeugung, Mittel beider Knie, in Grad (Seite) */
  kneeBend: Float64Array;
  /** Hüfthöhe über dem Boden relativ zum eigenen Mittelwert, in Rumpflängen (Seite) */
  bounce: Float64Array;
  /** Oberkörperneigung in Grad, positiv = nach vorn (Seite) */
  lean: Float64Array;
  /** Hilfsgrößen für das Overlay (Bildkoordinaten in Pixeln) */
  anchorX: Float64Array;
  anchorY: Float64Array;
  torso: Float64Array;
  /** Seitenansicht: +1 = Tänzer schaut im Bild nach rechts, −1 = nach links. Sonst 0. */
  facing: number;
  /** Wie die Kniewinkel gemessen wurden */
  kneeMethod: '3d' | '2d';
}

export function getFeature(s: FeatureSeries, key: FeatureKey): Float64Array {
  return s[key];
}

export function computeFeatures(c: CleanTrack, view: View): FeatureSeries {
  const n = c.t.length;
  const mk = () => new Float64Array(n).fill(NaN);
  const out: FeatureSeries = {
    t: c.t,
    hipTilt: mk(),
    hipShift: mk(),
    shoulderTilt: mk(),
    kneeBendL: mk(),
    kneeBendR: mk(),
    kneeBend: mk(),
    bounce: mk(),
    lean: mk(),
    anchorX: mk(),
    anchorY: mk(),
    torso: mk(),
    facing: 0,
    kneeMethod: c.world ? '3d' : '2d',
  };
  if (viewFamily(view) === 'side') computeSide(c, out);
  else computeFrontal(c, view, out);
  return out;
}

function computeFrontal(c: CleanTrack, view: View, out: FeatureSeries): void {
  const n = c.t.length;
  // Frontansicht: linke Körperseite des Tänzers liegt im Bild rechts (+x).
  const sx = view === 'front' ? 1 : -1;
  const X = (k: number, i: number) => sx * c.x[k][i];
  const Y = (k: number, i: number) => -c.y[k][i];

  for (let i = 0; i < n; i++) {
    if (!c.valid[i]) continue;

    // Seiten über die Position bestimmen, nicht über die Labels: robust gegen
    // vertauschte Links/Rechts-Zuordnung des Modells (v. a. in der Rückenansicht).
    const labelLeftIsLeft = X(LM.L_HIP, i) >= X(LM.R_HIP, i);
    const hipL = labelLeftIsLeft ? LM.L_HIP : LM.R_HIP;
    const hipR = labelLeftIsLeft ? LM.R_HIP : LM.L_HIP;
    const kneeL = labelLeftIsLeft ? LM.L_KNEE : LM.R_KNEE;
    const kneeR = labelLeftIsLeft ? LM.R_KNEE : LM.L_KNEE;
    const ankL = labelLeftIsLeft ? LM.L_ANKLE : LM.R_ANKLE;
    const ankR = labelLeftIsLeft ? LM.R_ANKLE : LM.L_ANKLE;
    const shL = X(LM.L_SHOULDER, i) >= X(LM.R_SHOULDER, i) ? LM.L_SHOULDER : LM.R_SHOULDER;
    const shR = shL === LM.L_SHOULDER ? LM.R_SHOULDER : LM.L_SHOULDER;

    const hipMidX = (X(hipL, i) + X(hipR, i)) / 2;
    const hipMidY = (Y(hipL, i) + Y(hipR, i)) / 2;
    const shMidX = (X(shL, i) + X(shR, i)) / 2;
    const shMidY = (Y(shL, i) + Y(shR, i)) / 2;
    const torso = Math.hypot(shMidX - hipMidX, shMidY - hipMidY);
    if (!(torso > 1)) continue;

    out.hipTilt[i] = deg(Math.atan2(Y(hipL, i) - Y(hipR, i), X(hipL, i) - X(hipR, i)));
    out.shoulderTilt[i] = deg(Math.atan2(Y(shL, i) - Y(shR, i), X(shL, i) - X(shR, i)));
    const ankMidX = (X(ankL, i) + X(ankR, i)) / 2;
    out.hipShift[i] = (hipMidX - ankMidX) / torso;
    // Von vorn zeigt das Knie beim Beugen zur Kamera: im Bild wirkt der Winkel viel
    // kleiner. Mit 3D-Daten wird der echte Winkel geschätzt, sonst der Bildwinkel.
    out.kneeBendL[i] = 180 - kneeAngle(c, hipL, kneeL, ankL, i);
    out.kneeBendR[i] = 180 - kneeAngle(c, hipR, kneeR, ankR, i);

    out.torso[i] = torso;
    out.anchorX[i] = (c.x[ankL][i] + c.x[ankR][i]) / 2;
    out.anchorY[i] = (c.y[ankL][i] + c.y[ankR][i]) / 2;
  }
}

/** Seitenansicht: Kniebeugung (beide Knie gemittelt), Auf und Ab der Hüfte, Oberkörperneigung. */
function computeSide(c: CleanTrack, out: FeatureSeries): void {
  const n = c.t.length;
  const facing = detectFacing(c);
  out.facing = facing;
  const ok = (k: number, i: number) => Number.isFinite(c.x[k][i]) && Number.isFinite(c.y[k][i]);
  const mid = (a: number, b: number, i: number, axis: Float64Array[]) =>
    ok(a, i) && ok(b, i) ? (axis[a][i] + axis[b][i]) / 2 : ok(a, i) ? axis[a][i] : axis[b][i];

  const height = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (!c.valid[i]) continue;
    const hx = mid(LM.L_HIP, LM.R_HIP, i, c.x);
    const hy = mid(LM.L_HIP, LM.R_HIP, i, c.y);
    const sx = mid(LM.L_SHOULDER, LM.R_SHOULDER, i, c.x);
    const sy = mid(LM.L_SHOULDER, LM.R_SHOULDER, i, c.y);
    const torso = Math.hypot(sx - hx, sy - hy);
    if (!(torso > 1)) continue;

    const bends: number[] = [];
    for (const [h, k, a] of [
      [LM.L_HIP, LM.L_KNEE, LM.L_ANKLE],
      [LM.R_HIP, LM.R_KNEE, LM.R_ANKLE],
    ]) {
      if (ok(h, i) && ok(k, i) && ok(a, i)) bends.push(180 - imageAngle(c, h, k, a, i));
    }
    out.kneeBend[i] = bends.reduce((s, v) => s + v, 0) / bends.length;

    // Boden = der tiefere Knöchel (Standbein); Bild-y wächst nach unten.
    let floor = -Infinity;
    for (const a of [LM.L_ANKLE, LM.R_ANKLE]) if (ok(a, i)) floor = Math.max(floor, c.y[a][i]);
    height[i] = floor - hy;
    // Neigung des Rumpfs gegen die Senkrechte, positiv = Schultern vor der Hüfte
    out.lean[i] = deg(Math.atan2(facing * (sx - hx), hy - sy));

    out.torso[i] = torso;
    out.anchorX[i] = mid(LM.L_ANKLE, LM.R_ANKLE, i, c.x);
    out.anchorY[i] = Number.isFinite(floor) ? floor : NaN;
  }

  // Hüfthöhe relativ zum eigenen Median und in Rumpflängen: Beinlänge und Abstand zur
  // Kamera fallen heraus, übrig bleibt das Auf und Ab.
  const torsoMed = median(out.torso);
  const hMed = median(height);
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(height[i])) out.bounce[i] = (height[i] - hMed) / torsoMed;
  }
}

/** Blickrichtung aus Zehen vor Ferse (Füße), ersatzweise Nase vor Schultern. */
function detectFacing(c: CleanTrack): number {
  let feet = 0;
  let head = 0;
  for (let i = 0; i < c.t.length; i++) {
    for (const [toe, heel] of [
      [LM.L_FOOT, LM.L_HEEL],
      [LM.R_FOOT, LM.R_HEEL],
    ]) {
      const d = c.x[toe][i] - c.x[heel][i];
      if (Number.isFinite(d)) feet += Math.sign(d);
    }
    const sh = (c.x[LM.L_SHOULDER][i] + c.x[LM.R_SHOULDER][i]) / 2;
    const d = c.x[LM.NOSE][i] - (Number.isFinite(sh) ? sh : c.x[LM.L_SHOULDER][i]);
    if (Number.isFinite(d)) head += Math.sign(d);
  }
  return (feet !== 0 ? feet : head) >= 0 ? 1 : -1;
}

/** Kniewinkel: in 3D, wenn Weltkoordinaten vorhanden sind, sonst im Bild. */
function kneeAngle(c: CleanTrack, a: number, b: number, d: number, i: number): number {
  const w = c.world;
  if (w) {
    const v1 = [w.x[a][i] - w.x[b][i], w.y[a][i] - w.y[b][i], w.z[a][i] - w.z[b][i]];
    const v2 = [w.x[d][i] - w.x[b][i], w.y[d][i] - w.y[b][i], w.z[d][i] - w.z[b][i]];
    const ang = angle(v1, v2);
    if (Number.isFinite(ang)) return ang;
  }
  return imageAngle(c, a, b, d, i);
}

function imageAngle(c: CleanTrack, a: number, b: number, d: number, i: number): number {
  return angle([c.x[a][i] - c.x[b][i], c.y[a][i] - c.y[b][i]], [c.x[d][i] - c.x[b][i], c.y[d][i] - c.y[b][i]]);
}

function angle(v1: number[], v2: number[]): number {
  let dot = 0;
  let n1 = 0;
  let n2 = 0;
  for (let k = 0; k < v1.length; k++) {
    dot += v1[k] * v2[k];
    n1 += v1[k] ** 2;
    n2 += v2[k] ** 2;
  }
  const cos = dot / Math.sqrt(n1 * n2);
  return deg(Math.acos(Math.max(-1, Math.min(1, cos))));
}

function median(a: ArrayLike<number>): number {
  const v = Array.from(a).filter(Number.isFinite).sort((x, y) => x - y);
  return v.length ? v[Math.floor(v.length / 2)] : 1;
}

const deg = (r: number) => (r * 180) / Math.PI;
