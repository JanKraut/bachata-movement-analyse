import type { Comparison, TrackAnalysis } from '../analysis/compare';
import { BINS, mod, phaseAt } from '../analysis/cycle';
import { LANDMARK_COUNT, LM, SKELETON_EDGES } from '../analysis/types';

export type Pt = [number, number] | null;

/** Punkte eines Frames in Pixelkoordinaten des Videos. */
export function framePoints(a: TrackAnalysis, i: number): Pt[] {
  const out: Pt[] = [];
  for (let k = 0; k < LANDMARK_COUNT; k++) {
    const x = a.clean.x[k][i];
    const y = a.clean.y[k][i];
    out.push(Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null);
  }
  return out;
}

export function frameIndex(a: TrackAnalysis, t: number): number {
  const n = a.clean.t.length;
  return Math.max(0, Math.min(n - 1, Math.round(t * a.track.fps)));
}

/** Phase der Referenz (0..1), die zum Zeitpunkt t im Schülervideo passt. */
export function refPhaseAt(stu: TrackAnalysis, cmp: Comparison, t: number): number {
  const stuBin = phaseAt(stu.profile, t) * BINS;
  return mod((stuBin - cmp.shift) / BINS, 1);
}

/**
 * „Geist“: Die Referenz-Pose in derselben Zyklusphase, auf die Füße und die
 * Rumpflänge des Schülers ausgerichtet.
 */
export function ghostPoints(ref: TrackAnalysis, stu: TrackAnalysis, cmp: Comparison, t: number): Pt[] | null {
  const i = frameIndex(stu, t);
  const ax = stu.features.anchorX[i];
  const ay = stu.features.anchorY[i];
  if (!Number.isFinite(ax) || !Number.isFinite(ay)) return null;

  const p = ref.profile;
  const phase = refPhaseAt(stu, cmp, t);
  const tMid = (ref.clean.t[p.i0] + ref.clean.t[p.i1]) / 2;
  let tRef = p.t0 + (Math.floor((tMid - p.t0) / p.period) + phase) * p.period;
  if (tRef > ref.clean.t[p.i1]) tRef -= p.period;
  if (tRef < ref.clean.t[p.i0]) tRef += p.period;
  const j = frameIndex(ref, tRef);
  const rx = ref.features.anchorX[j];
  const ry = ref.features.anchorY[j];
  if (!Number.isFinite(rx) || !Number.isFinite(ry)) return null;

  const scale = median(stu.features.torso) / median(ref.features.torso);
  // Front gegen Rücken bzw. Seitenansichten mit verschiedener Blickrichtung: spiegeln
  const mirror =
    ref.track.view === 'side' ? (ref.features.facing === stu.features.facing ? 1 : -1) : ref.track.view !== stu.track.view ? -1 : 1;
  return framePoints(ref, j).map((pt) =>
    pt ? [ax + mirror * (pt[0] - rx) * scale, ay + (pt[1] - ry) * scale] : null,
  );
}

export interface SkeletonStyle {
  color: string;
  width: number;
  outline?: string;
  hipColor?: string;
  alpha?: number;
  joints?: boolean;
}

export function drawSkeleton(ctx: CanvasRenderingContext2D, pts: Pt[], st: SkeletonStyle): void {
  ctx.save();
  ctx.globalAlpha = st.alpha ?? 1;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const passes: [string, number][] = st.outline ? [[st.outline, st.width + 3]] : [];
  passes.push([st.color, st.width]);
  for (const [color, width] of passes) {
    for (const [a, b] of SKELETON_EDGES) {
      const pa = pts[a];
      const pb = pts[b];
      if (!pa || !pb) continue;
      const isHip = (a === LM.L_HIP && b === LM.R_HIP) || (a === LM.R_HIP && b === LM.L_HIP);
      ctx.strokeStyle = isHip && st.hipColor && color === st.color ? st.hipColor : color;
      ctx.lineWidth = isHip ? width * 1.6 : width;
      ctx.beginPath();
      ctx.moveTo(pa[0], pa[1]);
      ctx.lineTo(pb[0], pb[1]);
      ctx.stroke();
    }
  }
  if (st.joints) {
    ctx.fillStyle = st.color;
    for (const k of [LM.L_HIP, LM.R_HIP, LM.L_KNEE, LM.R_KNEE, LM.L_SHOULDER, LM.R_SHOULDER]) {
      const p = pts[k];
      if (!p) continue;
      ctx.beginPath();
      ctx.arc(p[0], p[1], st.width * 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const nose = pts[LM.NOSE];
  if (nose) {
    ctx.strokeStyle = st.color;
    ctx.lineWidth = st.width;
    ctx.beginPath();
    ctx.arc(nose[0], nose[1], st.width * 4, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

const medCache = new WeakMap<Float64Array, number>();
function median(a: Float64Array): number {
  const c = medCache.get(a);
  if (c !== undefined) return c;
  const v = Array.from(a).filter(Number.isFinite).sort((x, y) => x - y);
  const m = v.length ? v[Math.floor(v.length / 2)] : 1;
  medCache.set(a, m);
  return m;
}
