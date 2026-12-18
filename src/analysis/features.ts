import type { CleanTrack } from './signal';
import { LM, type FeatureKey, type View } from './types';

/**
 * Merkmale pro Frame, im Bezugssystem des Tänzers:
 * +X = Richtung der linken Körperseite des Tänzers, +Y = oben.
 * So sind Front- und Rückenansicht direkt vergleichbar.
 */
export interface FeatureSeries {
  t: Float64Array;
  /** Neigung der Hüftlinie in Grad, positiv = linke Hüfte höher */
  hipTilt: Float64Array;
  /** Hüftmitte relativ zur Mitte zwischen den Füßen, in Rumpflängen, positiv = nach links */
  hipShift: Float64Array;
  /** Neigung der Schulterlinie in Grad, positiv = linke Schulter höher */
  shoulderTilt: Float64Array;
  /** Kniebeugung links/rechts in Grad (0 = gestreckt) */
  kneeBendL: Float64Array;
  kneeBendR: Float64Array;
  /** Hilfsgrößen für das Overlay (Bildkoordinaten in Pixeln) */
  anchorX: Float64Array;
  anchorY: Float64Array;
  torso: Float64Array;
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
    anchorX: mk(),
    anchorY: mk(),
    torso: mk(),
  };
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
    out.kneeBendL[i] = 180 - jointAngle(c, hipL, kneeL, ankL, i);
    out.kneeBendR[i] = 180 - jointAngle(c, hipR, kneeR, ankR, i);

    out.torso[i] = torso;
    out.anchorX[i] = (c.x[ankL][i] + c.x[ankR][i]) / 2;
    out.anchorY[i] = (c.y[ankL][i] + c.y[ankR][i]) / 2;
  }
  return out;
}

function jointAngle(c: CleanTrack, a: number, b: number, d: number, i: number): number {
  const v1x = c.x[a][i] - c.x[b][i];
  const v1y = c.y[a][i] - c.y[b][i];
  const v2x = c.x[d][i] - c.x[b][i];
  const v2y = c.y[d][i] - c.y[b][i];
  const cos = (v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y));
  return deg(Math.acos(Math.max(-1, Math.min(1, cos))));
}

const deg = (r: number) => (r * 180) / Math.PI;
