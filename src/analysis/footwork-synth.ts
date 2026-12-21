/**
 * Künstliche Bewegungsdaten einer Bachata-Tradicional-Choreografie (Solo).
 * Für Tests und den Demo-Modus, solange keine echten Videos vorliegen.
 */
import { DEPTH_GAIN, type Foot, type StepKind } from './footwork';
import { hipHeight, kneeFlex, type WeightEvent } from './knees';
import { gaussian } from './synthetic';
import { LANDMARK_COUNT, LM, type Landmark, type PoseFrame, type PoseTrack, type View } from './types';

/**
 * Zielposition des bewegten Fußes, relativ zum anderen Fuß.
 * 'place': Fuß hebt an und setzt am selben Platz wieder auf. 'out': Tap weit seitlich.
 * 'heel': Fersen-Tap vorn (leicht seitlich versetzt).
 */
export type Target = 'side' | 'close' | 'forward' | 'back' | 'cross-front' | 'cross-behind' | 'place' | 'out' | 'heel';

export interface ChoreoStep {
  /** Schlag (0 = erste „1“) */
  beat: number;
  foot: Foot;
  /** 'weight' = Gewichtswechsel am Platz, ohne dass sich der Fuß bewegt */
  kind: StepKind | 'weight';
  to?: Target;
}

const S = (beat: number, foot: Foot, to: Target): ChoreoStep => ({ beat, foot, kind: 'step', to });
const T = (beat: number, foot: Foot): ChoreoStep => ({ beat, foot, kind: 'tap', to: 'close' });
const W = (beat: number, foot: Foot): ChoreoStep => ({ beat, foot, kind: 'weight' });

/** 32 Zählzeiten: Seitschritt, Vor/Zurück, Hook (Kreuzen), Box. */
export const DEFAULT_CHOREO: ChoreoStep[] = [
  // Seitlicher Grundschritt
  S(0, 'L', 'side'), S(1, 'R', 'close'), S(2, 'L', 'side'), T(3, 'R'),
  S(4, 'R', 'side'), S(5, 'L', 'close'), S(6, 'R', 'side'), T(7, 'L'),
  // Vor und zurück (Rock-Step)
  S(8, 'L', 'forward'), W(9, 'R'), S(10, 'L', 'close'), T(11, 'R'),
  S(12, 'R', 'back'), W(13, 'L'), S(14, 'R', 'close'), T(15, 'L'),
  // Hook: hinten bzw. vorn kreuzen
  S(16, 'L', 'side'), S(17, 'R', 'cross-behind'), S(18, 'L', 'side'), T(19, 'R'),
  S(20, 'R', 'side'), S(21, 'L', 'cross-front'), S(22, 'R', 'side'), T(23, 'L'),
  // Box
  S(24, 'L', 'side'), S(25, 'R', 'close'), S(26, 'L', 'forward'), T(27, 'R'),
  S(28, 'R', 'side'), S(29, 'L', 'close'), S(30, 'R', 'back'), T(31, 'L'),
];

export interface ChoreoMistake {
  /** Index in der Schrittliste */
  index: number;
  /** Aufsetzen um so viele Sekunden verschoben (positiv = zu spät) */
  late?: number;
  missing?: boolean;
  wrongFoot?: boolean;
  to?: Target;
  kind?: StepKind;
}

export interface ChoreoSynthOptions {
  choreo?: ChoreoStep[];
  bpm?: number;
  /** Stillstand vor dem ersten Schlag (s) */
  leadIn?: number;
  tail?: number;
  fps?: number;
  view?: View;
  /** Faktor für die Schrittweite seitlich/vorn/hinten */
  stepScale?: number;
  /** Faktor für die Beinlänge (Körperbau), Rumpf bleibt gleich */
  legScale?: number;
  mistakes?: ChoreoMistake[];
  /** Wahrscheinlichkeit pro Frame, dass das Modell die Beine kurz vertauscht */
  labelSwapProb?: number;
  /** Modell beschriftet die Beine nach Bildseite (vertauscht beim Kreuzen) */
  positionalLabels?: boolean;
  width?: number;
  height?: number;
  torsoPx?: number;
  noise?: number;
  seed?: number;
}

interface FootState {
  pos: [number, number]; // X (links +), F (vorn +)
}

interface Move {
  foot: Foot;
  /** Abstand zum vorherigen Schritt in Schlägen (für Synkopen kürzer als 1) */
  gap: number;
  kind: StepKind | 'weight';
  tLand: number;
  tLift: number;
  from: [number, number];
  to: [number, number];
}

export function synthChoreo(o: ChoreoSynthOptions = {}): PoseTrack & { moves: Move[] } {
  const opt = {
    choreo: DEFAULT_CHOREO,
    bpm: 120,
    leadIn: 1.5,
    tail: 1.5,
    fps: 30,
    view: 'front' as View,
    stepScale: 1,
    legScale: 1,
    mistakes: [] as ChoreoMistake[],
    labelSwapProb: 0,
    positionalLabels: false,
    width: 1080,
    height: 1920,
    torsoPx: 300,
    noise: 0.0012,
    seed: 1,
    ...o,
  };
  const beatLen = 60 / opt.bpm;
  const swing = 0.55 * beatLen;
  const feet: Record<Foot, FootState> = { L: { pos: [0.15, 0] }, R: { pos: [-0.15, 0] } };

  // Schrittliste mit Fehlern
  const steps: (ChoreoStep & { shift: number })[] = [];
  opt.choreo.forEach((st, idx) => {
    const m = opt.mistakes.find((x) => x.index === idx);
    if (m?.missing) return;
    const foot: Foot = m?.wrongFoot ? (st.foot === 'L' ? 'R' : 'L') : st.foot;
    steps.push({ ...st, foot, to: m?.to ?? st.to, kind: m?.kind ?? st.kind, shift: m?.late ?? 0 });
  });

  // Bewegungen berechnen
  const moves: Move[] = [];
  let prevBeat = -Infinity;
  for (const st of steps) {
    const tLand = opt.leadIn + st.beat * beatLen + st.shift;
    const foot = feet[st.foot];
    const other = feet[st.foot === 'L' ? 'R' : 'L'];
    const from: [number, number] = [...foot.pos];
    const to = st.kind === 'weight' ? from : target(st.to ?? 'close', st.foot, other.pos, opt.stepScale, from);
    // Synkopen (halbe Schläge): Schwung passt in die kürzere Lücke
    const gap = Math.min(1, st.beat - prevBeat);
    const sw = Math.min(swing, 0.8 * gap * beatLen);
    moves.push({ foot: st.foot, kind: st.kind, gap, tLand, tLift: tLand - (st.kind === 'weight' ? 0 : sw), from, to });
    foot.pos = to;
    prevBeat = st.beat;
  }
  const duration = opt.leadIn + (opt.choreo[opt.choreo.length - 1].beat + 1) * beatLen + opt.tail;

  const rnd = gaussian(opt.seed);
  let us = (opt.seed * 2654435761) >>> 0 || 1;
  const uni = () => {
    us ^= us << 13;
    us ^= us >>> 17;
    us ^= us << 5;
    return (us >>> 0) / 4294967296;
  };
  // Gewicht kommt an: Schritte und Gewichtswechsel, keine Taps (treibt die Knie)
  const events: WeightEvent[] = moves.filter((m) => m.kind !== 'tap').map((m) => ({ foot: m.foot, t: m.tLand }));
  const frames: PoseFrame[] = [];
  const n = Math.round(duration * opt.fps);
  const sx = opt.view === 'front' ? 1 : -1;
  const fs = opt.view === 'front' ? 1 : -1;
  let swapLeft = 0;
  for (let i = 0; i < n; i++) {
    const t = i / opt.fps;
    const P = bodyAt(t, moves, events, beatLen, opt.legScale);
    const side = opt.view === 'side';
    let lm: Landmark[] = P.map(([X, Y, F]) => {
      // Seite: Der Tänzer schaut im Bild nach rechts, vorn/hinten liegt auf der Bildachse.
      const px = opt.width / 2 + (side ? F : sx * X) * opt.torsoPx;
      const py = opt.height * 0.9 - Y * opt.torsoPx + (side ? 0 : fs * F * DEPTH_GAIN * opt.torsoPx);
      return {
        x: px / opt.width + rnd() * opt.noise,
        y: py / opt.height + rnd() * opt.noise,
        z: 0,
        v: 0.95,
        // Wie MediaPipe worldLandmarks: Damit wird die Kniebeugung der Referenz genauso
        // in 3D gemessen wie die des Schülers.
        w: [X * 0.5, -Y * 0.5, -F * 0.5],
      };
    });
    // Fehler des Pose-Modells nachbilden
    if (swapLeft <= 0 && opt.labelSwapProb > 0 && uni() < opt.labelSwapProb) swapLeft = 3 + Math.floor(uni() * 6);
    const crossed = P[LM.L_ANKLE][0] < P[LM.R_ANKLE][0];
    if (swapLeft > 0 || (opt.positionalLabels && crossed)) lm = swapLegLabels(lm);
    swapLeft--;
    frames.push({ t, lm });
  }
  return { frames, width: opt.width, height: opt.height, fps: opt.fps, duration, view: opt.view, moves };
}

/** Zielposition [X (links +), F (vorn +)] in Rumpflängen. Wird auch von der Übungsseite verwendet. */
export function target(
  to: Target,
  foot: Foot,
  other: [number, number],
  scale: number,
  own: [number, number] = other,
): [number, number] {
  const s = foot === 'L' ? 1 : -1; // nach außen
  const [ox, of] = other;
  switch (to) {
    case 'place':
      return [own[0], own[1]];
    case 'out':
      return [ox + s * (0.3 + 0.45 * scale), of];
    case 'heel':
      return [ox + s * 0.3, of + 0.42];
    case 'side':
      return [ox + s * (0.3 + 0.45 * scale), of];
    case 'close':
      return [ox + s * 0.28, of];
    case 'forward':
      return [ox + s * 0.28, of + 0.7 * scale];
    case 'back':
      return [ox + s * 0.28, of - 0.7 * scale];
    case 'cross-front':
      return [ox - s * 0.25, of + 0.35];
    case 'cross-behind':
      return [ox - s * 0.25, of - 0.35];
  }
}

function swapLegLabels(lm: Landmark[]): Landmark[] {
  const out = lm.slice();
  for (const [l, r] of [
    [LM.L_KNEE, LM.R_KNEE],
    [LM.L_ANKLE, LM.R_ANKLE],
    [LM.L_HEEL, LM.R_HEEL],
    [LM.L_FOOT, LM.R_FOOT],
  ]) {
    out[l] = lm[r];
    out[r] = lm[l];
  }
  return out;
}

const smooth = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

/** Fußposition und Hubhöhe zum Zeitpunkt t */
function footAt(foot: Foot, t: number, moves: Move[]): { pos: [number, number]; lift: number } {
  const own = moves.filter((m) => m.foot === foot && m.kind !== 'weight');
  let pos: [number, number] = own.length ? own[0].from : foot === 'L' ? [0.15, 0] : [-0.15, 0];
  for (const m of own) {
    if (t >= m.tLand) {
      pos = m.to;
      continue;
    }
    if (t > m.tLift) {
      const u = (t - m.tLift) / (m.tLand - m.tLift);
      const e = smooth(u);
      return {
        pos: [m.from[0] + (m.to[0] - m.from[0]) * e, m.from[1] + (m.to[1] - m.from[1]) * e],
        lift: 0.13 * Math.sin(Math.PI * u),
      };
    }
    break;
  }
  return { pos, lift: 0 };
}

/** Anteil des Gewichts auf dem linken Fuß (0..1) */
function weightLeft(t: number, moves: Move[], beatLen: number): number {
  let w = 0.5;
  for (const m of moves) {
    if (m.kind === 'tap') continue;
    const goal = m.foot === 'L' ? 0.88 : 0.12;
    const t0 = m.tLand - 0.1 * beatLen;
    const t1 = m.tLand + Math.min(0.3, 0.6 * m.gap) * beatLen;
    if (t <= t0) break;
    w = w + (goal - w) * smooth((t - t0) / (t1 - t0));
  }
  return w;
}

type P3 = [number, number, number];

/** Leichte natürliche Vorlage des Oberkörpers (≈ 3°), sichtbar in der Seitenansicht */
const POSTURE_LEAN = 0.05;

/**
 * Knie im Raum: Ober- und Unterschenkel je `seg` lang, das Knie geht nach vorn und leicht
 * nach außen. Daraus folgt die echte Beugung, auch wenn sie von vorn kaum zu sehen ist.
 */
function knee3d(hip: P3, ank: P3, seg: number, outward: number): P3 {
  const d = ank.map((v, k) => v - hip[k]);
  const len = Math.hypot(...d);
  const h = Math.sqrt(Math.max(0, seg * seg - (len * len) / 4));
  // Beugerichtung senkrecht zur Beinachse
  const dir = [0.25 * outward, 0, 1];
  const along = d.reduce((a, v, k) => a + v * dir[k], 0) / (len * len);
  const n = dir.map((v, k) => v - along * d[k]);
  const nl = Math.hypot(...n);
  return hip.map((v, k) => v + d[k] / 2 + (n[k] / nl) * h) as P3;
}

/** Punkte im Tänzer-Koordinatensystem: [X, Höhe Y, Tiefe F], Einheit Rumpflänge. */
function bodyAt(t: number, moves: Move[], events: WeightEvent[], beatLen: number, legScale: number): [number, number, number][] {
  const l = footAt('L', t, moves);
  const r = footAt('R', t, moves);
  const wl = weightLeft(t, moves, beatLen);
  const hipX = r.pos[0] + (l.pos[0] - r.pos[0]) * wl;
  const hipF = r.pos[1] + (l.pos[1] - r.pos[1]) * wl;
  // Die Knie treiben die Hüfte: Standbein drückt bis zum „&“ hoch, Spielbein gibt nach.
  // Daraus ergeben sich Höhe und Neigung der Hüfte (Segmentlänge so, dass im Mittel 1,8 · Beinmaß).
  const seg = (1.8 * legScale - 0.08) / (2 * Math.cos((14 * Math.PI) / 360));
  const flex = kneeFlex(t, events, beatLen);
  const side = (hx: number, foot: [number, number]) => Math.hypot(hx - foot[0], hipF - foot[1]);
  const hipL: [number, number] = [hipX + 0.25, 0.08 + hipHeight(flex.L.deg, side(hipX + 0.25, l.pos), seg)];
  const hipR: [number, number] = [hipX - 0.25, 0.08 + hipHeight(flex.R.deg, side(hipX - 0.25, r.pos), seg)];
  const hipY = (hipL[1] + hipR[1]) / 2;
  const ankL: [number, number] = [l.pos[0], 0.08 + l.lift];
  const ankR: [number, number] = [r.pos[0], 0.08 + r.lift];
  const kneeL = knee3d([...hipL, hipF], [...ankL, l.pos[1]], seg, 1);
  const kneeR = knee3d([...hipR, hipF], [...ankR, r.pos[1]], seg, -1);
  const sh: [number, number] = [hipX, hipY + 1];
  const shF = hipF + POSTURE_LEAN;

  const P: [number, number, number][] = Array.from({ length: LANDMARK_COUNT }, () => [sh[0], sh[1] + 0.55, shF]);
  const put = (k: number, p: [number, number], f: number) => (P[k] = [p[0], p[1], f]);
  put(LM.L_SHOULDER, [sh[0] + 0.42, sh[1]], shF);
  put(LM.R_SHOULDER, [sh[0] - 0.42, sh[1]], shF);
  put(LM.L_ELBOW, [sh[0] + 0.6, sh[1] - 0.5], shF);
  put(LM.R_ELBOW, [sh[0] - 0.6, sh[1] - 0.5], shF);
  put(LM.L_WRIST, [sh[0] + 0.5, sh[1] - 0.9], shF);
  put(LM.R_WRIST, [sh[0] - 0.5, sh[1] - 0.9], shF);
  put(LM.L_HIP, hipL, hipF);
  put(LM.R_HIP, hipR, hipF);
  P[LM.L_KNEE] = kneeL;
  P[LM.R_KNEE] = kneeR;
  put(LM.L_ANKLE, ankL, l.pos[1]);
  put(LM.R_ANKLE, ankR, r.pos[1]);
  put(LM.L_HEEL, [ankL[0] - 0.02, ankL[1] - 0.07], l.pos[1]);
  put(LM.R_HEEL, [ankR[0] + 0.02, ankR[1] - 0.07], r.pos[1]);
  put(LM.L_FOOT, [ankL[0] + 0.06, ankL[1] - 0.09], l.pos[1] + 0.1);
  put(LM.R_FOOT, [ankR[0] - 0.06, ankR[1] - 0.09], r.pos[1] + 0.1);
  return P;
}
