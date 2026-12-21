import { LANDMARK_COUNT, LM, type Landmark, type PoseFrame, type PoseTrack, type View } from './types';

/**
 * Erzeugt künstliche Bewegungsdaten eines Bachata-Grundschritts.
 * Dient für automatische Tests und den Demo-Modus ohne Videos.
 */
export interface SynthOptions {
  duration?: number;
  fps?: number;
  /** Dauer eines 8er-Zyklus in Sekunden (4 s = 120 BPM) */
  period?: number;
  /** Zeitversatz des Zyklus in Sekunden */
  phaseSec?: number;
  /** Maximale Hüftneigung in Grad, wenn das Gewicht links bzw. rechts ist */
  hipTiltL?: number;
  hipTiltR?: number;
  /** Seitliche Hüftverschiebung in Rumpflängen */
  shiftL?: number;
  shiftR?: number;
  /** Eigene Schwankung der Schulterlinie in Grad */
  shoulderTilt?: number;
  /** Anteil der Hüftneigung, den der Oberkörper mitmacht (0 = perfekte Isolation) */
  shoulderFollow?: number;
  kneeBend?: number;
  kneeExtra?: number;
  view?: View;
  width?: number;
  height?: number;
  /** Rumpflänge in Pixeln */
  torsoPx?: number;
  /** Stillstand am Anfang und Ende in Sekunden */
  stillSec?: number;
  noise?: number;
  seed?: number;
  /** 3D-Weltkoordinaten mitliefern (wie MediaPipe worldLandmarks) */
  world?: boolean;
  /**
   * Knie beugen sich zur Kamera hin statt seitlich (realistisch für die Frontansicht):
   * im Bild wirkt das Bein gestreckt, nur die 3D-Daten zeigen die Beugung.
   */
  kneeDepth?: boolean;
}

export function synthTrack(o: SynthOptions = {}): PoseTrack {
  const opt = {
    duration: 24,
    fps: 30,
    period: 4,
    phaseSec: 0,
    hipTiltL: 7,
    hipTiltR: 7,
    shiftL: 0.18,
    shiftR: 0.18,
    shoulderTilt: 0.8,
    shoulderFollow: 0,
    kneeBend: 10,
    kneeExtra: 14,
    view: 'front' as View,
    width: 720,
    height: 1280,
    torsoPx: 260,
    stillSec: 1.5,
    noise: 0.0015,
    seed: 1,
    world: false,
    kneeDepth: false,
    ...o,
  };
  const rnd = gaussian(opt.seed);
  const frames: PoseFrame[] = [];
  const n = Math.round(opt.duration * opt.fps);
  for (let i = 0; i < n; i++) {
    const t = i / opt.fps;
    const env = envelope(t, opt.stillSec, opt.duration - opt.stillSec);
    const pts = bodyAt(t, env, opt);
    // Tiefe der Knie (zur Kamera hin, in Rumpflängen), nur mit kneeDepth
    const depth = new Map<number, number>();
    if (opt.kneeDepth) {
      for (const [h, k, a] of [
        [LM.L_HIP, LM.L_KNEE, LM.L_ANKLE],
        [LM.R_HIP, LM.R_KNEE, LM.R_ANKLE],
      ]) {
        const [hx, hy] = pts[h];
        const [ax, ay] = pts[a];
        const [kx, ky] = pts[k];
        const mid: [number, number] = [(hx + ax) / 2, (hy + ay) / 2];
        depth.set(k, Math.hypot(kx - mid[0], ky - mid[1]));
        pts[k] = mid;
      }
    }
    const lm: Landmark[] = pts.map(([X, Y], k) => {
      const px = opt.width / 2 + (opt.view === 'front' ? 1 : -1) * X * opt.torsoPx;
      const py = opt.height * 0.92 - Y * opt.torsoPx;
      const l: Landmark = {
        x: px / opt.width + rnd() * opt.noise,
        y: py / opt.height + rnd() * opt.noise,
        z: 0,
        v: 0.95,
      };
      // Welt: Meter, Ursprung Hüfte, y nach unten, z negativ = zur Kamera
      if (opt.world) l.w = [X * 0.5, -(Y - 1.85) * 0.5, -(depth.get(k) ?? 0) * 0.5];
      return l;
    });
    frames.push({ t, lm });
  }
  return { frames, width: opt.width, height: opt.height, fps: opt.fps, duration: opt.duration, view: opt.view };
}

type Opt = Required<SynthOptions>;

/** Körperpunkte im Tänzer-Koordinatensystem (X = links, Y = oben, Einheit = Rumpflänge). */
function bodyAt(t: number, env: number, o: Opt): [number, number][] {
  const s = Math.sin((2 * Math.PI * (t - o.phaseSec)) / o.period) * env;
  const g = Math.sign(s) * Math.abs(s) ** 0.7;
  const shift = s > 0 ? o.shiftL * s : o.shiftR * s;
  const tilt = rad(g > 0 ? o.hipTiltL * g : o.hipTiltR * g);
  const travel = 0.35 * s; // seitlicher Schritt
  const bendL = rad(o.kneeBend + o.kneeExtra * Math.max(0, -s));
  const bendR = rad(o.kneeBend + o.kneeExtra * Math.max(0, s));

  const P: [number, number][] = Array.from({ length: LANDMARK_COUNT }, () => [0, 0]);
  const ankL: [number, number] = [travel + 0.32, 0.08];
  const ankR: [number, number] = [travel - 0.32, 0.08];
  const hipMid: [number, number] = [travel + shift, 1.85 - 0.25 * (Math.sin(bendL) + Math.sin(bendR))];
  const hipL: [number, number] = [hipMid[0] + 0.3 * Math.cos(tilt), hipMid[1] + 0.3 * Math.sin(tilt)];
  const hipR: [number, number] = [hipMid[0] - 0.3 * Math.cos(tilt), hipMid[1] - 0.3 * Math.sin(tilt)];
  const kneeL = knee(hipL, ankL, bendL, 1);
  const kneeR = knee(hipR, ankR, bendR, -1);

  const shTilt = rad(o.shoulderTilt * Math.sin((2 * Math.PI * (t - o.phaseSec)) / o.period) * env) + o.shoulderFollow * tilt;
  const shMid: [number, number] = [travel + shift * 0.35, hipMid[1] + 1];
  const shL: [number, number] = [shMid[0] + 0.45 * Math.cos(shTilt), shMid[1] + 0.45 * Math.sin(shTilt)];
  const shR: [number, number] = [shMid[0] - 0.45 * Math.cos(shTilt), shMid[1] - 0.45 * Math.sin(shTilt)];
  const nose: [number, number] = [shMid[0], shMid[1] + 0.55];

  for (let k = 0; k < LANDMARK_COUNT; k++) P[k] = nose;
  P[LM.L_SHOULDER] = shL;
  P[LM.R_SHOULDER] = shR;
  P[LM.L_ELBOW] = [shL[0] + 0.15, shL[1] - 0.55];
  P[LM.R_ELBOW] = [shR[0] - 0.15, shR[1] - 0.55];
  P[LM.L_WRIST] = [shL[0] + 0.05, shL[1] - 1.0];
  P[LM.R_WRIST] = [shR[0] - 0.05, shR[1] - 1.0];
  P[LM.L_HIP] = hipL;
  P[LM.R_HIP] = hipR;
  P[LM.L_KNEE] = kneeL;
  P[LM.R_KNEE] = kneeR;
  P[LM.L_ANKLE] = ankL;
  P[LM.R_ANKLE] = ankR;
  P[LM.L_HEEL] = [ankL[0] - 0.03, 0.0];
  P[LM.R_HEEL] = [ankR[0] + 0.03, 0.0];
  P[LM.L_FOOT] = [ankL[0] + 0.1, -0.02];
  P[LM.R_FOOT] = [ankR[0] - 0.1, -0.02];
  return P;
}

/** Knie so platzieren, dass der Winkel Hüfte–Knie–Knöchel im Bild 180° − bend beträgt. */
export function knee(hip: [number, number], ank: [number, number], bend: number, outward: number): [number, number] {
  const mx = (hip[0] + ank[0]) / 2;
  const my = (hip[1] + ank[1]) / 2;
  const dx = ank[0] - hip[0];
  const dy = ank[1] - hip[1];
  const len = Math.hypot(dx, dy);
  const d = (len / 2) * Math.tan(bend / 2);
  // Normale zur Beinachse, nach außen
  let nx = -dy / len;
  let ny = dx / len;
  if (nx * outward < 0) (nx = -nx), (ny = -ny);
  return [mx + nx * d, my + ny * d];
}

function envelope(t: number, a: number, b: number): number {
  const ramp = 0.6;
  if (t <= a || t >= b) return 0;
  const x = Math.min(1, (t - a) / ramp, (b - t) / ramp);
  return x * x * (3 - 2 * x);
}

const rad = (d: number) => (d * Math.PI) / 180;

export function gaussian(seed: number): () => number {
  let s = seed >>> 0 || 1;
  const uni = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let r = Math.imul(s ^ (s >>> 15), 1 | s);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
  return () => {
    const u = Math.max(1e-12, uni());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * uni());
  };
}

export interface SideSynthOptions {
  duration?: number;
  fps?: number;
  /** Dauer eines 8er-Zyklus in Sekunden (4 s = 120 BPM) */
  period?: number;
  phaseSec?: number;
  /** Grundbeugung der Knie in Grad */
  kneeBend?: number;
  /** Zusätzliche Beugung bei jedem Schritt in Grad */
  kneeExtra?: number;
  /** Oberkörperneigung in Grad, positiv = nach vorn */
  lean?: number;
  /** Schaukeln des Oberkörpers in Grad */
  leanSway?: number;
  /** +1 = Tänzer schaut im Bild nach rechts, −1 = nach links */
  facing?: 1 | -1;
  width?: number;
  height?: number;
  torsoPx?: number;
  stillSec?: number;
  noise?: number;
  seed?: number;
}

/**
 * Seitenansicht eines Bachata-Grundschritts: auf jedem Schritt (1–3, 5–7) gehen die
 * Knie tiefer, auf dem Tap (4, 8) nur leicht. Die Hüfthöhe ergibt sich aus der Beinlänge.
 */
export function synthSideTrack(o: SideSynthOptions = {}): PoseTrack {
  const opt = {
    duration: 24,
    fps: 30,
    period: 4,
    phaseSec: 0,
    kneeBend: 12,
    kneeExtra: 16,
    lean: 3,
    leanSway: 1,
    facing: 1 as 1 | -1,
    width: 1280,
    height: 720,
    torsoPx: 150,
    stillSec: 1.5,
    noise: 0.0015,
    seed: 1,
    ...o,
  };
  const rnd = gaussian(opt.seed);
  const L = 0.9; // Ober- bzw. Unterschenkel in Rumpflängen
  const frames: PoseFrame[] = [];
  const n = Math.round(opt.duration * opt.fps);
  for (let i = 0; i < n; i++) {
    const t = i / opt.fps;
    const env = envelope(t, opt.stillSec, opt.duration - opt.stillSec);
    const beats = (8 * (t - opt.phaseSec)) / opt.period;
    const count = ((Math.floor(beats) % 8) + 8) % 8;
    const u = beats - Math.floor(beats);
    const pulse = Math.sin(Math.PI * u) ** 2 * (count === 3 || count === 7 ? 0.3 : 1);
    const bend = rad(opt.kneeBend + opt.kneeExtra * pulse * env);
    const lean = rad(opt.lean + opt.leanSway * Math.sin((2 * Math.PI * (t - opt.phaseSec)) / opt.period) * env);
    const half = Math.floor(((((t - opt.phaseSec) / opt.period) * 2) % 2 + 2) % 2); // welches Bein steht

    const P: [number, number][] = Array.from({ length: LANDMARK_COUNT }, () => [0, 0]);
    const floorY = 0.08;
    const hipMid: [number, number] = [0, floorY + 2 * L * Math.cos(bend / 2)];
    const legs: [number, number, number][] = [
      [LM.L_HIP, LM.L_KNEE, LM.L_ANKLE],
      [LM.R_HIP, LM.R_KNEE, LM.R_ANKLE],
    ];
    legs.forEach(([h, k, a], li) => {
      const standing = li === half;
      // Spielbein: etwas versetzt und leicht angehoben, gleiche Kniebeugung
      const ank: [number, number] = standing ? [0.02, floorY] : [-0.08 * env, floorY + 0.03 * pulse * env];
      const hip: [number, number] = [hipMid[0] + (li ? -0.02 : 0.02), hipMid[1]];
      const b = Math.acos(Math.min(1, Math.hypot(hip[0] - ank[0], hip[1] - ank[1]) / (2 * L))) * 2;
      P[h] = hip;
      P[a] = ank;
      P[k] = knee(hip, ank, b, 1);
      const heel = a === LM.L_ANKLE ? LM.L_HEEL : LM.R_HEEL;
      const toe = a === LM.L_ANKLE ? LM.L_FOOT : LM.R_FOOT;
      P[heel] = [ank[0] - 0.06, ank[1] - 0.07];
      P[toe] = [ank[0] + 0.18, ank[1] - 0.08];
    });
    const shMid: [number, number] = [hipMid[0] + Math.sin(lean), hipMid[1] + Math.cos(lean)];
    P[LM.NOSE] = [shMid[0] + 0.15, shMid[1] + 0.5];
    for (let k = 1; k <= 10; k++) P[k] = P[LM.NOSE];
    P[LM.L_SHOULDER] = [shMid[0] + 0.02, shMid[1]];
    P[LM.R_SHOULDER] = [shMid[0] - 0.02, shMid[1]];
    P[LM.L_ELBOW] = [shMid[0] + 0.1, shMid[1] - 0.55];
    P[LM.R_ELBOW] = [shMid[0] + 0.05, shMid[1] - 0.55];
    P[LM.L_WRIST] = [shMid[0] + 0.3, shMid[1] - 0.8];
    P[LM.R_WRIST] = [shMid[0] + 0.25, shMid[1] - 0.8];
    for (const k of [17, 18, 19, 20, 21, 22]) P[k] = P[k % 2 ? LM.L_WRIST : LM.R_WRIST];

    const lm: Landmark[] = P.map(([X, Y]) => ({
      x: (opt.width / 2 + opt.facing * X * opt.torsoPx) / opt.width + rnd() * opt.noise,
      y: (opt.height * 0.95 - Y * opt.torsoPx) / opt.height + rnd() * opt.noise,
      z: 0,
      v: 0.95,
    }));
    frames.push({ t, lm });
  }
  return { frames, width: opt.width, height: opt.height, fps: opt.fps, duration: opt.duration, view: 'side' };
}
