/**
 * Übungsseite: animierte Figur (Front, Seite, Boden) zum Mittanzen der eingebauten Übungen.
 * Die Fußpositionen kommen aus denselben Definitionen und derselben Zielfunktion wie die
 * eingebaute Referenz der Analyse (exercises.ts, footwork-synth.ts). Hüfte, Knie und Arme
 * sind hier für die Darstellung modelliert (Federn, Akzent beim Tap, Knie per IK).
 */
import type { Foot } from '../analysis/footwork';
import { target, type ChoreoStep, type Target } from '../analysis/footwork-synth';
import { DEFAULT_BPM, EXERCISES, STEP_SCALE, defaultRepeats, mirrorSteps, type Exercise } from '../analysis/exercises';
import { KNEE_SOFT, PUSH_UP_BEATS, hipHeight, kneeFlex, type KneePhase, type WeightEvent } from '../analysis/knees';

type V2 = [number, number];
type V3 = [number, number, number];

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const op = (f: Foot): Foot => (f === 'L' ? 'R' : 'L');

/* ---------------- Bewegungsmodell (Einheit: Rumpflänge) ---------------- */

const THIGH = 0.95;
const SHIN = 0.95;

interface Move {
  f: Foot;
  k: ChoreoStep['kind'];
  tg?: Target;
  tLand: number;
  tLift: number;
  swing: number;
  gap: number;
  from: V2;
  to: V2;
}

interface Model {
  ex: Exercise;
  moves: Move[];
  /** Gewicht kommt an (Schritte, Gewichtswechsel): treibt die Knie */
  events: WeightEvent[];
  base: Move[];
  L: number;
  cX: number;
  cF: number;
}

function genLoop(steps: ChoreoStep[], start: Record<Foot, V2>): { moves: Move[]; feet: Record<Foot, V2> } {
  const feet: Record<Foot, V2> = { L: [...start.L], R: [...start.R] };
  const out: Move[] = [];
  let prev = -1;
  for (const st of steps) {
    const own = feet[st.foot];
    const from: V2 = [...own];
    const to: V2 = st.kind === 'weight' ? from : target(st.to ?? 'close', st.foot, feet[op(st.foot)], STEP_SCALE, own);
    const gap = prev < 0 ? 1 : st.beat - prev;
    const swing = Math.min(0.5, 0.8 * gap);
    out.push({ f: st.foot, k: st.kind, tg: st.to, tLand: st.beat, tLift: st.kind === 'weight' ? st.beat : st.beat - swing, swing, gap, from, to });
    feet[st.foot] = to;
    prev = st.beat;
  }
  return { moves: out, feet };
}

let model: Model;

function buildModel(ex: Exercise, startRight: boolean): void {
  const steps = startRight ? mirrorSteps(ex.steps) : ex.steps;
  let feet: Record<Foot, V2> = { L: [0.15, 0], R: [-0.15, 0] };
  feet = genLoop(steps, feet).feet;
  feet = genLoop(steps, feet).feet;
  const base = genLoop(steps, feet).moves;
  const L = ex.counts;
  const sh = (d: number) => base.map((m) => ({ ...m, tLand: m.tLand + d, tLift: m.tLift + d }));
  let cx = 0;
  let cf = 0;
  for (const m of base) {
    cx += m.to[0];
    cf += m.to[1];
  }
  const moves = [...sh(-L), ...base, ...sh(L)];
  const events = moves.filter((m) => m.k !== 'tap').map((m) => ({ foot: m.f, t: m.tLand }));
  model = { ex, moves, events, base, L, cX: cx / base.length, cF: cf / base.length };
}

const sm = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

function footAt(foot: Foot, t: number): { pos: V2; lift: number; heel: boolean } {
  let pos: V2 | null = null;
  let last: Move | null = null;
  for (const m of model.moves) {
    if (m.f !== foot || m.k === 'weight') continue;
    if (pos === null) pos = m.from;
    if (t >= m.tLand) {
      pos = m.to;
      last = m;
      continue;
    }
    if (t > m.tLift) {
      const u = (t - m.tLift) / (m.tLand - m.tLift);
      const e = sm(u);
      return {
        pos: [m.from[0] + (m.to[0] - m.from[0]) * e, m.from[1] + (m.to[1] - m.from[1]) * e],
        lift: (m.k === 'tap' ? 0.06 : 0.1) * Math.sin(Math.PI * u),
        heel: m.k === 'tap' && m.tg === 'heel' && u > 0.5,
      };
    }
    break;
  }
  // Nach einem Fersen-Tap bleibt die Spitze oben, bis sich der Fuß wieder bewegt
  return { pos: pos ?? (foot === 'L' ? [0.15, 0] : [-0.15, 0]), lift: 0, heel: !!last && last.k === 'tap' && last.tg === 'heel' };
}

/** Anteil des Gewichts auf dem linken Fuß (0..1) */
function weightLeft(t: number): number {
  let w = 0.5;
  for (const m of model.moves) {
    if (m.k === 'tap') continue;
    const g = m.f === 'L' ? 0.9 : 0.1;
    const t0 = m.tLand - 0.1;
    const t1 = m.tLand + Math.min(0.3, 0.6 * m.gap);
    if (t <= t0) break;
    w = w + (g - w) * sm((t - t0) / (t1 - t0));
  }
  return w;
}

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: V3) => Math.sqrt(dot(a, a));
const lerp3 = (a: V3, b: V3, u: number): V3 => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
const lerp2 = (a: V2, b: V2, u: number): V2 => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];

/** Knie per Zwei-Gelenk-IK, gebeugt nach vorn (und leicht nach außen) */
function knee(hip: V3, ank: V3, s: number): V3 {
  const d = sub(ank, hip);
  const L = len(d);
  if (L >= THIGH + SHIN - 1e-4) return add(hip, mul(d, THIGH / (THIGH + SHIN)));
  const dn = mul(d, 1 / L);
  const x = (THIGH * THIGH - SHIN * SHIN + L * L) / (2 * L);
  const h = Math.sqrt(Math.max(0, THIGH * THIGH - x * x));
  const f: V3 = [0.12 * s, 0, 1];
  let p = sub(f, mul(dn, dot(f, dn)));
  p = mul(p, 1 / len(p));
  return add(add(hip, mul(dn, x)), mul(p, h));
}

interface FootPose {
  heel: V3;
  toe: V3;
}
interface Pose {
  hipL: V3;
  hipR: V3;
  kneeL: V3;
  kneeR: V3;
  ankL: V3;
  ankR: V3;
  fL: FootPose;
  fR: FootPose;
  shL: V3;
  shR: V3;
  elL: V3;
  elR: V3;
  wrL: V3;
  wrR: V3;
  head: V3;
  neck: V3;
  wl: number;
  feet: Record<Foot, { pos: V2; lift: number }>;
  knee: Record<Foot, KneePhase>;
}

/** Körperpunkte [X (links +), Y oben, F vorn] zum Schlag t (innerhalb eines Durchgangs) */
function pose(t: number, still: boolean): Pose {
  const l = footAt('L', t);
  const r = footAt('R', t);
  const wl = weightLeft(t);
  // Kleiner seitlicher Akzent der Hüfte zum Standbein beim Tap
  let accX = 0;
  for (const m of model.moves) {
    if (m.k !== 'tap') continue;
    accX += Math.exp(-(((t - m.tLand) / 0.2) ** 2)) * 0.035 * (m.f === 'L' ? -1 : 1);
  }
  const hipX = r.pos[0] + (l.pos[0] - r.pos[0]) * wl + accX;
  const hipF = r.pos[1] + (l.pos[1] - r.pos[1]) * wl;
  // Die Knie treiben die Hüfte: Standbein drückt hoch, Spielbein gibt nach
  const flex = kneeFlex(t, model.events, 1);
  const hy = (hx: number, p: V2, deg: number) => 0.08 + hipHeight(deg, Math.hypot(hx - p[0], hipF - p[1]), THIGH);
  const yL = hy(hipX + 0.22, l.pos, flex.L.deg);
  const yR = hy(hipX - 0.22, r.pos, flex.R.deg);
  const hipY = (yL + yR) / 2;
  const tilt = (yL - yR) / 2;
  const hipL: V3 = [hipX + 0.22, yL, hipF];
  const hipR: V3 = [hipX - 0.22, yR, hipF];
  const ankL: V3 = [l.pos[0], 0.08 + l.lift + (l.heel ? 0.03 : 0), l.pos[1]];
  const ankR: V3 = [r.pos[0], 0.08 + r.lift + (r.heel ? 0.03 : 0), r.pos[1]];
  const midX = (l.pos[0] + r.pos[0]) / 2;
  const shX = hipX - (hipX - midX) * 0.45;
  const shT = -tilt * 0.25;
  const shY = hipY + 1.0;
  const sway = still ? 0 : 0.03 * Math.sin(Math.PI * t);
  const foot = (a: V3, heel: boolean): FootPose =>
    heel
      ? { heel: [a[0], 0.02, a[2] - 0.06], toe: [a[0], 0.14, a[2] + 0.2] }
      : { heel: [a[0], a[1] - 0.06, a[2] - 0.08], toe: [a[0], a[1] - 0.07, a[2] + 0.22] };
  return {
    hipL,
    hipR,
    kneeL: knee(hipL, ankL, 1),
    kneeR: knee(hipR, ankR, -1),
    ankL,
    ankR,
    fL: foot(ankL, l.heel),
    fR: foot(ankR, r.heel),
    shL: [shX + 0.4, shY + shT, hipF],
    shR: [shX - 0.4, shY - shT, hipF],
    elL: [shX + 0.5, shY - 0.48, hipF + 0.1 + sway],
    elR: [shX - 0.5, shY - 0.48, hipF + 0.1 - sway],
    wrL: [shX + 0.3, shY - 0.58, hipF + 0.48 + sway],
    wrR: [shX - 0.3, shY - 0.58, hipF + 0.48 - sway],
    head: [shX, shY + 0.42, hipF],
    neck: [shX, shY + 0.12, hipF],
    wl,
    feet: { L: l, R: r },
    knee: { L: flex.L.phase, R: flex.R.phase },
  };
}

/* ---------------- Zeichnen ---------------- */

const C = {
  body: '#f1ece2',
  bodyFar: '#c9c1b2',
  arm: '#e4ddd0',
  L: '#6fc3ff',
  R: '#ff5a5f',
  Ld: '#2f6fae',
  shoeL: '#1d4f86',
  shoeR: '#8e1f2a',
  hip: '#ffffff',
  belt: '#16233a',
};
type Ctx = CanvasRenderingContext2D;
type Proj = (p: V3) => V2;
interface View {
  c: HTMLCanvasElement;
  g: Ctx | null;
  w: number;
  h: number;
}
const views: Record<'front' | 'side' | 'floor' | 'knee', View> = {
  knee: { c: $<HTMLCanvasElement>('cKnee'), g: null, w: 0, h: 0 },
  front: { c: $<HTMLCanvasElement>('cFront'), g: null, w: 0, h: 0 },
  side: { c: $<HTMLCanvasElement>('cSide'), g: null, w: 0, h: 0 },
  floor: { c: $<HTMLCanvasElement>('cFloor'), g: null, w: 0, h: 0 },
};
const resizeObserver = new ResizeObserver(() => {
  for (const v of Object.values(views)) {
    const r = v.c.getBoundingClientRect();
    const d = Math.min(2, devicePixelRatio || 1);
    v.c.width = Math.max(1, Math.round(r.width * d));
    v.c.height = Math.max(1, Math.round(r.height * d));
    v.g = v.c.getContext('2d');
    v.g?.setTransform(d, 0, 0, d, 0, 0);
    v.w = r.width;
    v.h = r.height;
  }
  draw();
});
for (const v of Object.values(views)) resizeObserver.observe(v.c.parentElement!);

function poly(g: Ctx, pts: V2[], col: string): void {
  g.fillStyle = col;
  g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
  g.closePath();
  g.fill();
}
function dot2(g: Ctx, p: V2, r: number, col: string): void {
  g.fillStyle = col;
  g.beginPath();
  g.arc(p[0], p[1], r, 0, 7);
  g.fill();
}
/** Gliedmaße mit Breite je Stützpunkt (verjüngt) */
function limb(g: Ctx, pts: V2[], ws: number[], col: string): void {
  const P: V2[] = [];
  const W: number[] = [];
  for (let i = 0; i < pts.length - 1; i++)
    for (let j = 0; j < 4; j++) {
      const u = j / 4;
      P.push(lerp2(pts[i], pts[i + 1], u));
      W.push(ws[i] + (ws[i + 1] - ws[i]) * u);
    }
  P.push(pts[pts.length - 1]);
  W.push(ws[ws.length - 1]);
  const A: V2[] = [];
  const B: V2[] = [];
  for (let i = 0; i < P.length; i++) {
    const p0 = P[Math.max(0, i - 1)];
    const p1 = P[Math.min(P.length - 1, i + 1)];
    let dx = p1[0] - p0[0];
    let dy = p1[1] - p0[1];
    let l = Math.hypot(dx, dy);
    if (l < 1e-6) [dx, dy, l] = [0, 1, 1];
    const nx = -dy / l;
    const ny = dx / l;
    A.push([P[i][0] + (nx * W[i]) / 2, P[i][1] + (ny * W[i]) / 2]);
    B.push([P[i][0] - (nx * W[i]) / 2, P[i][1] - (ny * W[i]) / 2]);
  }
  poly(g, [...A, ...B.reverse()], col);
  dot2(g, P[0], W[0] / 2, col);
  dot2(g, P[P.length - 1], W[W.length - 1] / 2, col);
}
function legShape(g: Ctx, pr: Proj, k: number, hip: V3, kn: V3, an: V3, ft: FootPose, col: string, shoe: string, far: boolean): void {
  const h = pr(hip);
  const q = pr(kn);
  const a = pr(an);
  limb(g, [h, lerp2(h, q, 0.5), q, lerp2(q, a, 0.33), a], [0.25 * k, 0.21 * k, 0.15 * k, 0.165 * k, 0.095 * k], col);
  dot2(g, q, 0.075 * k, far ? 'rgba(0,0,0,.12)' : 'rgba(255,255,255,.18)');
  limb(g, [pr(ft.heel), pr(lerp3(ft.heel, ft.toe, 0.55)), pr(ft.toe)], [0.11 * k, 0.12 * k, 0.08 * k], shoe);
}
function armShape(g: Ctx, pr: Proj, k: number, s: V3, e: V3, w: V3, col: string, hand: string): void {
  limb(g, [pr(s), pr(e), pr(w)], [0.14 * k, 0.11 * k, 0.085 * k], col);
  dot2(g, pr(w), 0.065 * k, hand);
}
/** Punkte wie im Overlay der Analyse (MediaPipe-Landmarks) */
function trackPoints(g: Ctx, pr: Proj, P: Pose): void {
  const pts = [P.shL, P.shR, P.elL, P.elR, P.wrL, P.wrR, P.hipL, P.hipR, P.kneeL, P.kneeR, P.ankL, P.ankR, P.fL.heel, P.fR.heel, P.fL.toe, P.fR.toe];
  const E = [[0, 1], [0, 2], [2, 4], [1, 3], [3, 5], [0, 6], [1, 7], [6, 7], [6, 8], [8, 10], [10, 12], [10, 14], [12, 14], [7, 9], [9, 11], [11, 13], [11, 15], [13, 15]];
  g.lineWidth = 2;
  g.strokeStyle = 'rgba(255,255,255,.85)';
  for (const [a, b] of E) {
    const A = pr(pts[a]);
    const B = pr(pts[b]);
    g.beginPath();
    g.moveTo(A[0], A[1]);
    g.lineTo(B[0], B[1]);
    g.stroke();
  }
  pts.forEach((p, i) => {
    const q = pr(p);
    dot2(g, q, 4.5, '#fff');
    dot2(g, q, 3, i % 2 ? C.R : C.L);
  });
}

/** Pfeil am Knie: ▲ = aus dem Knie hochdrücken (strecken), ▼ = Knie gibt nach */
function kneeBadge(g: Ctx, p: V2, phase: KneePhase, col: string, k: number): void {
  if (phase === 'straight') return;
  const up = phase === 'push-up';
  const r = (up ? 0.11 : 0.08) * k;
  g.save();
  g.globalAlpha = up ? 1 : 0.7;
  g.fillStyle = up ? '#fff' : col;
  g.strokeStyle = up ? col : 'rgba(255,255,255,.7)';
  g.lineWidth = up ? 3 : 1.5;
  g.beginPath();
  if (up) {
    g.moveTo(p[0], p[1] - r);
    g.lineTo(p[0] + r * 0.9, p[1] + r * 0.7);
    g.lineTo(p[0] - r * 0.9, p[1] + r * 0.7);
  } else {
    g.moveTo(p[0], p[1] + r);
    g.lineTo(p[0] + r * 0.9, p[1] - r * 0.7);
    g.lineTo(p[0] - r * 0.9, p[1] - r * 0.7);
  }
  g.closePath();
  g.fill();
  g.stroke();
  g.restore();
}

/** Knie-Zeitleiste für den aktuellen Takt: Beugung links/rechts, Hochdrück-Phasen markiert */
function drawKneeChart(tl: number, count: boolean): void {
  const { g, w, h } = views.knee;
  if (!g) return;
  g.clearRect(0, 0, w, h);
  const b0 = count ? 0 : Math.floor(tl / 8) * 8;
  const padL = 58;
  const padR = 8;
  const top = 8;
  const bot = h - 20;
  const X = (b: number) => padL + ((b - b0 + 0.25) / 8) * (w - padL - padR);
  const Y = (deg: number) => bot - (1 - deg / (KNEE_SOFT + 4)) * (bot - top);
  g.font = '12px system-ui,sans-serif';
  g.fillStyle = '#b9c9e6';
  g.textAlign = 'left';
  g.fillText('straight', 4, Y(2) + 4);
  g.fillText('soft', 4, Y(KNEE_SOFT) + 4);
  // Hochdrück-Fenster: vom Aufsetzen auf der Zählzeit bis zum „&“
  for (const e of model.events) {
    if (e.t < b0 - 0.75 || e.t > b0 + 7.75) continue;
    const x0 = Math.max(padL, X(e.t));
    const x1 = Math.min(w - padR, X(e.t + PUSH_UP_BEATS));
    if (x1 <= x0) continue;
    g.fillStyle = e.foot === 'L' ? 'rgba(111,195,255,.22)' : 'rgba(255,90,95,.22)';
    g.fillRect(x0, top, x1 - x0, bot - top);
    g.fillStyle = e.foot === 'L' ? C.L : C.R;
    g.textAlign = 'center';
    g.fillText('↑', (x0 + x1) / 2, top + 12);
  }
  // Zählzeiten
  g.textAlign = 'center';
  for (let i = 0; i < 16; i++) {
    const b = b0 + i / 2 - 0.25 + 0.25;
    const x = X(b);
    if (x < padL || x > w - padR) continue;
    g.fillStyle = i % 2 ? 'rgba(185,201,230,.7)' : '#fff';
    g.font = i % 2 ? '11px system-ui,sans-serif' : '600 12px system-ui,sans-serif';
    g.fillText(i % 2 ? '&' : String(((Math.floor(b) % 8) + 8) % 8 + 1), x, h - 5);
    g.strokeStyle = 'rgba(255,255,255,.07)';
    g.beginPath();
    g.moveTo(x, top);
    g.lineTo(x, bot);
    g.stroke();
  }
  for (const f of ['L', 'R'] as Foot[]) {
    g.strokeStyle = f === 'L' ? C.L : C.R;
    g.lineWidth = 2.5;
    g.beginPath();
    for (let i = 0; i <= 160; i++) {
      const b = b0 - 0.25 + (i / 160) * 8;
      const deg = kneeFlex(b, model.events, 1)[f].deg;
      const x = X(b);
      if (i) g.lineTo(x, Y(deg));
      else g.moveTo(x, Y(deg));
    }
    g.stroke();
  }
  if (!count && (st.playing || st.beat > 0)) {
    const x = X(tl);
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(x, top);
    g.lineTo(x, bot);
    g.stroke();
  }
}

const LEG: Record<Foot, string> = { L: 'left', R: 'right' };
/** Knie-Ansage für den Moment, z. B. "Push up through the left leg ↑ · right knee soft ↓" */
function kneeText(P: Pose): string {
  const part = (f: Foot) =>
    ({
      'push-up': `push up through the ${LEG[f]} leg ↑`,
      straight: `${LEG[f]} leg straight`,
      soft: `${LEG[f]} knee soft ↓`,
      landing: `${LEG[f]} foot lands on a soft knee`,
    })[P.knee[f]];
  // Zuerst das Bein, das gerade arbeitet (hochdrücken oder gestreckt stehen)
  const rank = (f: Foot) => ({ 'push-up': 0, straight: 1, landing: 2, soft: 3 })[P.knee[f]];
  const order: Foot[] = rank('L') <= rank('R') ? ['L', 'R'] : ['R', 'L'];
  const txt = order.map(part).join(' · ');
  return txt.charAt(0).toUpperCase() + txt.slice(1);
}

let trail: V2[] = [];

function drawFront(P: Pose): void {
  const { g, w, h } = views.front;
  if (!g) return;
  g.clearRect(0, 0, w, h);
  const k = Math.min(h / 4.3, w / 2.4);
  const base = h * 0.93;
  const cx = w / 2;
  const m = st.mirror ? -1 : 1;
  const pr: Proj = (p) => [cx + m * (p[0] - model.cX) * k, base - p[1] * k + (p[2] - model.cF) * k * 0.14];
  g.fillStyle = 'rgba(0,0,0,.2)';
  g.beginPath();
  g.ellipse(cx + m * ((P.ankL[0] + P.ankR[0]) / 2 - model.cX) * k, base + 4, k * 0.8, k * 0.09, 0, 0, 7);
  g.fill();
  // Spur der Hüftmitte
  const hc = pr(lerp3(P.hipL, P.hipR, 0.5));
  if (st.playing) {
    trail.push(hc);
    if (trail.length > 40) trail.shift();
  }
  g.lineWidth = 3;
  for (let i = 1; i < trail.length; i++) {
    g.strokeStyle = `rgba(255,255,255,${(0.35 * i) / trail.length})`;
    g.beginPath();
    g.moveTo(trail[i - 1][0], trail[i - 1][1]);
    g.lineTo(trail[i][0], trail[i][1]);
    g.stroke();
  }
  const legL = () => legShape(g, pr, k, P.hipL, P.kneeL, P.ankL, P.fL, C.L, C.shoeL, false);
  const legR = () => legShape(g, pr, k, P.hipR, P.kneeR, P.ankR, P.fR, C.R, C.shoeR, false);
  if (P.ankL[2] < P.ankR[2]) {
    legL();
    legR();
  } else {
    legR();
    legL();
  }
  // Rumpf: Schultern, Brust, Taille, Hüfte
  const hL = P.hipL;
  const hR = P.hipR;
  const F = hL[2];
  const sx = (P.shL[0] + P.shR[0]) / 2;
  const hx = (hL[0] + hR[0]) / 2;
  const wx = sx + (hx - sx) * 0.7;
  const wy = (hL[1] + hR[1]) / 2 + 0.42;
  poly(
    g,
    [
      pr([sx + 0.44, P.shL[1] + 0.02, F]),
      pr([sx + 0.38, P.shL[1] - 0.28, F]),
      pr([wx + 0.27, wy, F]),
      pr([hL[0] + 0.06, hL[1] + 0.08, F]),
      pr([hR[0] - 0.06, hR[1] + 0.08, F]),
      pr([wx - 0.27, wy, F]),
      pr([sx - 0.38, P.shR[1] - 0.28, F]),
      pr([sx - 0.44, P.shR[1] + 0.02, F]),
    ],
    C.body,
  );
  dot2(g, pr(P.shL), 0.09 * k, C.body);
  dot2(g, pr(P.shR), 0.09 * k, C.body);
  // Gürtel zeigt die Neigung des Beckens
  limb(g, [pr([hL[0] + 0.05, hL[1] + 0.08, F]), pr([hR[0] - 0.05, hR[1] + 0.08, F])], [0.1 * k, 0.1 * k], C.belt);
  g.strokeStyle = C.hip;
  g.lineWidth = k * 0.035;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(...pr(P.hipL));
  g.lineTo(...pr(P.hipR));
  g.stroke();
  dot2(g, pr(P.hipL), k * 0.06, C.L);
  dot2(g, pr(P.hipR), k * 0.06, C.R);
  limb(g, [pr(P.neck), pr(add(P.neck, [0, -0.16, 0]))], [0.15 * k, 0.17 * k], C.body);
  const hd = pr(P.head);
  g.fillStyle = C.body;
  g.beginPath();
  g.ellipse(hd[0], hd[1], k * 0.17, k * 0.21, 0, 0, 7);
  g.fill();
  g.fillStyle = 'rgba(22,35,58,.35)';
  g.beginPath();
  g.ellipse(hd[0], hd[1] - k * 0.1, k * 0.17, k * 0.11, 0, Math.PI, 0);
  g.fill();
  armShape(g, pr, k, P.shL, P.elL, P.wrL, C.arm, C.body);
  armShape(g, pr, k, P.shR, P.elR, P.wrR, C.arm, C.body);
  kneeBadge(g, pr(add(P.kneeL, [0.24, 0, 0])), P.knee.L, C.L, k);
  kneeBadge(g, pr(add(P.kneeR, [-0.24, 0, 0])), P.knee.R, C.R, k);
  if (st.joints) trackPoints(g, pr, P);
}

function drawSide(P: Pose): void {
  const { g, w, h } = views.side;
  if (!g) return;
  g.clearRect(0, 0, w, h);
  const k = Math.min(h / 4.3, w / 2.2);
  const base = h * 0.93;
  const cx = w * 0.46;
  const pr: Proj = (p) => [cx + (p[2] - model.cF) * k, base - p[1] * k];
  g.fillStyle = 'rgba(0,0,0,.2)';
  g.beginPath();
  g.ellipse(cx, base + 4, k * 0.7, k * 0.08, 0, 0, 7);
  g.fill();
  // Blick nach rechts: Die linke Körperseite ist von der Kamera abgewandt
  legShape(g, pr, k, P.hipL, P.kneeL, P.ankL, P.fL, C.Ld, '#163a63', true);
  armShape(g, pr, k, P.shL, P.elL, P.wrL, C.bodyFar, C.bodyFar);
  const hc = lerp3(P.hipL, P.hipR, 0.5);
  const sc = lerp3(P.shL, P.shR, 0.5);
  const Y = hc[1];
  const S = sc[1];
  const f = hc[2];
  const fs = sc[2];
  poly(
    g,
    [
      pr([0, S + 0.05, fs - 0.13]),
      pr([0, S + 0.05, fs + 0.1]),
      pr([0, S - 0.3, fs + 0.2]),
      pr([0, Y + 0.45, f + 0.12]),
      pr([0, Y - 0.02, f + 0.15]),
      pr([0, Y - 0.08, f - 0.05]),
      pr([0, Y + 0.05, f - 0.19]),
      pr([0, Y + 0.42, f - 0.1]),
      pr([0, S - 0.3, fs - 0.15]),
    ],
    C.body,
  );
  limb(g, [pr([0, Y + 0.1, f - 0.17]), pr([0, Y + 0.1, f + 0.14])], [0.1 * k, 0.1 * k], C.belt);
  limb(g, [pr(P.neck), pr(add(P.neck, [0, -0.16, 0]))], [0.15 * k, 0.17 * k], C.body);
  const hd = pr(P.head);
  g.fillStyle = C.body;
  g.beginPath();
  g.ellipse(hd[0], hd[1], k * 0.19, k * 0.21, 0, 0, 7);
  g.fill();
  dot2(g, [hd[0] + k * 0.18, hd[1] + k * 0.02], k * 0.045, C.body);
  g.fillStyle = 'rgba(22,35,58,.35)';
  g.beginPath();
  g.ellipse(hd[0] - k * 0.05, hd[1] - k * 0.08, k * 0.17, k * 0.14, 0, Math.PI * 0.95, Math.PI * 1.9);
  g.fill();
  legShape(g, pr, k, P.hipR, P.kneeR, P.ankR, P.fR, C.R, C.shoeR, false);
  armShape(g, pr, k, P.shR, P.elR, P.wrR, C.arm, C.body);
  dot2(g, pr(hc), k * 0.055, C.hip);
  kneeBadge(g, pr(add(P.kneeR, [0, 0, 0.24])), P.knee.R, C.R, k);
  kneeBadge(g, pr(add(P.kneeL, [0, 0.14, 0.24])), P.knee.L, C.L, k);
  if (st.joints) trackPoints(g, pr, P);
}

function footShape(g: Ctx, x: number, y: number, kf: number, col: string, fill: boolean | null, alpha: number, label: string): void {
  g.save();
  g.globalAlpha = alpha;
  g.translate(x, y);
  g.beginPath();
  g.ellipse(0, -kf * 0.12, kf * 0.07, kf * 0.1, 0, 0, 7);
  g.ellipse(0, kf * 0.01, kf * 0.055, kf * 0.065, 0, 0, 7);
  if (fill) {
    g.fillStyle = col;
    g.fill();
  } else {
    g.setLineDash(fill === null ? [4, 4] : []);
    g.strokeStyle = col;
    g.lineWidth = 2.5;
    g.stroke();
  }
  g.restore();
  if (label) {
    g.fillStyle = '#fff';
    g.font = '600 13px system-ui,sans-serif';
    g.textAlign = 'center';
    g.fillText(label, x, y + kf * 0.2);
  }
}

function drawFloor(P: Pose, t: number): void {
  const { g, w, h } = views.floor;
  if (!g) return;
  g.clearRect(0, 0, w, h);
  const kf = Math.min(w / 2.2, h / 1.7);
  const cx = w / 2;
  const cy = h * 0.58;
  const pr = (x: number, f: number): V2 => [cx - (x - model.cX) * kf, cy - (f - model.cF) * kf];
  g.strokeStyle = 'rgba(255,255,255,.08)';
  g.lineWidth = 1;
  for (let i = -4; i <= 4; i++) {
    const x = cx + i * 0.25 * kf;
    const y = cy + i * 0.25 * kf;
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, h);
    g.stroke();
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(w, y);
    g.stroke();
  }
  g.fillStyle = '#cfe0ff';
  g.font = '13px system-ui,sans-serif';
  g.textAlign = 'center';
  g.fillText('front ↑', cx, h - 8);
  const nx = model.moves.find((m) => m.tLand > t + 0.05 && m.k !== 'weight');
  if (nx) {
    const p = pr(nx.to[0], nx.to[1]);
    footShape(g, p[0], p[1], kf, C[nx.f], null, 0.9, countLabel(nx.tLand));
  }
  for (const f of ['L', 'R'] as Foot[]) {
    const Fp = P.feet[f];
    const p = pr(Fp.pos[0], Fp.pos[1]);
    const wt = f === 'L' ? P.wl : 1 - P.wl;
    footShape(g, p[0], p[1], kf * (1 + Fp.lift * 2), C[f], wt > 0.5, Fp.lift > 0.01 ? 0.6 : 0.95, '');
  }
  const hp = pr((P.hipL[0] + P.hipR[0]) / 2, P.hipL[2]);
  g.strokeStyle = '#fff';
  g.lineWidth = 2;
  g.beginPath();
  g.arc(hp[0], hp[1] - kf * 0.05, 7, 0, 7);
  g.stroke();
  dot2(g, [hp[0], hp[1] - kf * 0.05], 2.5, '#fff');
}

const angle = (a: V3, b: V3, c: V3) => {
  const u = sub(a, b);
  const v = sub(c, b);
  return (Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (len(u) * len(v))))) * 180) / Math.PI;
};
let meterKey = '';
function meter(P: Pose): void {
  const wl = Math.round(P.wl * 100);
  const tilt = (Math.atan2(P.hipL[1] - P.hipR[1], P.hipL[0] - P.hipR[0]) * 180) / Math.PI;
  const kl = 180 - angle(P.hipL, P.kneeL, P.ankL);
  const kr = 180 - angle(P.hipR, P.kneeR, P.ankR);
  const key = [wl, tilt.toFixed(1), Math.round(kl), Math.round(kr), P.knee.L, P.knee.R].join();
  if (key === meterKey) return;
  meterKey = key;
  $('wL').style.width = `${wl}%`;
  $('wLt').textContent = `Left ${wl}%`;
  $('wRt').textContent = `Right ${100 - wl}%`;
  $('mTilt').textContent = `${Math.abs(tilt).toFixed(1)}° ${Math.abs(tilt) < 0.3 ? 'level' : tilt > 0 ? 'left hip up' : 'right hip up'}`;
  $('mKnee').textContent = `L ${Math.round(kl)}° · R ${Math.round(kr)}°`;
  $('kneeNow').textContent = kneeText(P);
}

/* ---------------- Texte ---------------- */

/** Zählzeit eines Schlags, z. B. "5" oder "3&" */
function countLabel(b: number): string {
  const lb = ((b % model.L) + model.L) % model.L;
  const c = (Math.floor(lb + 1e-6) % 8) + 1;
  return Math.abs(lb - Math.round(lb)) > 0.25 ? `${c}&` : String(c);
}
const FN: Record<Foot, string> = { L: 'Left', R: 'Right' };
function stepText(m: Move): string {
  if (m.k === 'weight') return `Weight back onto the ${FN[m.f].toLowerCase()} foot, the foot stays`;
  if (m.k === 'tap')
    return ({ close: 'taps next to the standing foot, no weight', out: 'taps out to the side, no weight', heel: 'heel tap in front, no weight' } as Record<string, string>)[m.tg ?? 'close'] ?? 'tap, no weight';
  return (
    ({
      side: 'steps to the side',
      close: 'closes next to the other foot',
      forward: 'steps forward',
      back: 'steps back',
      'cross-front': 'crosses in front',
      'cross-behind': 'crosses behind',
      place: 'steps in place',
    } as Record<string, string>)[m.tg ?? 'close'] ?? 'steps'
  );
}
/** Knie-Hinweis je Schritt für die Tabelle */
function kneeStep(m: Move): string {
  const other = LEG[op(m.f)];
  if (m.k === 'tap') return `${other[0].toUpperCase() + other.slice(1)} leg stays straight, ${LEG[m.f]} knee soft`;
  if (m.k === 'weight') return `Push up through the ${LEG[m.f]} leg until the &`;
  return `Land soft, push up through the ${LEG[m.f]} leg until the &`;
}
const cueFor = (m: Move) => (m.k === 'weight' ? stepText(m) : `${FN[m.f]} foot ${stepText(m)}`);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/* ---------------- Zustand und Oberfläche ---------------- */

interface State {
  ex: string;
  bpm: number;
  mirror: boolean;
  right: boolean;
  sound: boolean;
  joints: boolean;
  once: boolean;
  playing: boolean;
  started: boolean;
  beat: number;
}
const st: State = { ex: 'basic', bpm: DEFAULT_BPM, mirror: true, right: false, sound: true, joints: false, once: false, playing: false, started: false, beat: 1.35 };
const STORE = 'bachata-practice';
try {
  const saved = JSON.parse(localStorage.getItem(STORE) || '{}') as Partial<State>;
  for (const k of ['ex', 'bpm', 'mirror', 'right', 'sound', 'joints', 'once'] as const) if (k in saved) (st as unknown as Record<string, unknown>)[k] = saved[k];
} catch {
  /* kein Speicher verfügbar */
}
// Link aus der Analyse: ?exercise=…&bpm=…&right=1
const q = new URLSearchParams(location.search);
if (q.get('exercise')) st.ex = q.get('exercise')!;
if (Number(q.get('bpm')) >= 60 && Number(q.get('bpm')) <= 200) st.bpm = Number(q.get('bpm'));
if (q.has('right')) st.right = q.get('right') === '1';

function save(): void {
  try {
    const { ex, bpm, mirror, right, sound, joints, once } = st;
    localStorage.setItem(STORE, JSON.stringify({ ex, bpm, mirror, right, sound, joints, once }));
  } catch {
    /* ignorieren */
  }
}

const repeats = () => defaultRepeats(model.ex);
const runBeats = () => repeats() * model.L;

$('exList').innerHTML = EXERCISES.map((e) => `<button data-id="${e.id}" aria-pressed="false">${esc(e.name)}</button>`).join('');

let lastRow = -1;
/** Aufnahme-Durchgang beendet: Hinweis stehen lassen, bis wieder gestartet wird */
let finished = false;
function selectEx(id: string): void {
  const ex = EXERCISES.find((e) => e.id === id) ?? EXERCISES[0];
  st.ex = ex.id;
  finished = false;
  buildModel(ex, st.right);
  trail = [];
  lastRow = -1;
  document.querySelectorAll<HTMLButtonElement>('#exList button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === ex.id)));
  $('exName').textContent = ex.name;
  $('exEs').textContent = `${ex.subtitle}${st.right ? ' · starting right' : ' · starting left'}`;
  $('exNotes').innerHTML = ex.notes.map((n) => `<li>${esc(n)}</li>`).join('');
  $('steps').innerHTML = model.base
    .map(
      (m, i) =>
        `<tr data-i="${i}"><td class="c">${countLabel(m.tLand)}${model.L > 8 ? `<small class="bar"> · bar ${Math.floor(m.tLand / 8) + 1}</small>` : ''}</td><td class="${m.f === 'L' ? 'lf' : 'rf'}">${FN[m.f]}</td><td>${m.k === 'weight' ? 'Weight change, foot stays' : esc(stepText(m))}</td><td class="kn">${esc(kneeStep(m))}</td></tr>`,
    )
    .join('');
  $('onceLabel').textContent = `Stop after ${runBeats()} counts (for filming)`;
  const params = new URLSearchParams({ ref: 'builtin', exercise: ex.id, bpm: String(st.bpm), right: st.right ? '1' : '0', mode: 'choreo' });
  // Adresse der Analyse: neben dieser Seite, außer eine eigenständige Kopie gibt sie per <meta name="analysis-url"> vor
  const app = document.querySelector<HTMLMetaElement>('meta[name="analysis-url"]')?.content || './index.html';
  $<HTMLAnchorElement>('checkLink').href = `${app}?${params}`;
  if (st.beat >= model.L) st.beat %= model.L;
  save();
  renderBeats(-1);
  draw();
}

function renderBeats(cur: number): void {
  const c = cur < 0 ? -1 : Math.floor(cur + 0.5) % model.L;
  const bar = Math.floor(Math.max(0, c) / 8);
  let h = '';
  for (let i = 0; i < 8; i++) {
    const b = bar * 8 + i;
    const ms = model.base.filter((m) => Math.floor(m.tLand + 1e-6) === b);
    h += `<div class="${c === b ? 'on' : ''}">${i + 1}<i>${ms
      .map((m) => `<span class="${m.f}${m.k === 'tap' ? ' t' : ''}">${m.f}${m.k === 'tap' ? '·t' : m.k === 'weight' ? '·w' : ''}</span>`)
      .join(' ')}</i></div>`;
  }
  $('beats').innerHTML = h;
  $('beats').dataset.key = `${bar}:${c}`;
}

$('exList').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  if (!st.playing) {
    st.beat = 0;
    st.started = false;
  }
  selectEx(b.dataset.id!);
  if (st.playing) restartClock(0);
});
const bpmInput = $<HTMLInputElement>('bpm');
bpmInput.value = String(st.bpm);
$('bpmOut').textContent = `${st.bpm} BPM`;
bpmInput.addEventListener('input', () => {
  const b = st.playing ? curBeat() : st.beat;
  st.bpm = Number(bpmInput.value);
  $('bpmOut').textContent = `${st.bpm} BPM`;
  if (st.playing) restartClock(b);
  selectEx(st.ex);
});
const toggles: [string, 'mirror' | 'right' | 'sound' | 'joints' | 'once'][] = [
  ['mirror', 'mirror'],
  ['right', 'right'],
  ['sound', 'sound'],
  ['joints', 'joints'],
  ['once', 'once'],
];
for (const [id, key] of toggles) {
  const el = $<HTMLInputElement>(id);
  el.checked = st[key];
  el.addEventListener('change', () => {
    st[key] = el.checked;
    if (key === 'mirror') {
      trail = [];
      $('frontLabel').textContent = st.mirror ? 'Front, mirrored' : 'Front, as filmed';
    }
    if (key === 'right') selectEx(st.ex);
    save();
    draw();
  });
}
$('frontLabel').textContent = st.mirror ? 'Front, mirrored' : 'Front, as filmed';

/* ---------------- Takt und Klang ---------------- */

let ac: AudioContext | null = null;
let master: GainNode | null = null;
let noise: AudioBuffer | null = null;
let startAt = 0;
let nextEighth = 0;
const now = () => (ac ? ac.currentTime : performance.now() / 1000);
const beatSec = () => 60 / st.bpm;
const curBeat = () => (now() - startAt) / beatSec();
function restartClock(beat: number): void {
  startAt = now() - beat * beatSec();
  nextEighth = Math.ceil(beat * 2);
}
function ensureAudio(): void {
  if (ac) return;
  try {
    ac = new AudioContext();
    master = ac.createGain();
    master.gain.value = 0.6;
    master.connect(ac.destination);
    noise = ac.createBuffer(1, Math.round(ac.sampleRate * 0.08), ac.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  } catch {
    ac = null;
  }
}
function guira(t: number, v: number): void {
  const s = ac!.createBufferSource();
  s.buffer = noise;
  const f = ac!.createBiquadFilter();
  f.type = 'highpass';
  f.frequency.value = 6000;
  const g = ac!.createGain();
  g.gain.setValueAtTime(v, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
  s.connect(f).connect(g).connect(master!);
  s.start(t);
  s.stop(t + 0.08);
}
function bongo(t: number, fr: number, v: number, dur = 0.14): void {
  const o = ac!.createOscillator();
  o.frequency.setValueAtTime(fr, t);
  o.frequency.exponentialRampToValueAtTime(fr * 0.65, t + dur);
  const g = ac!.createGain();
  g.gain.setValueAtTime(v, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(master!);
  o.start(t);
  o.stop(t + dur + 0.02);
}
function schedule(): void {
  if (!ac || !st.playing) return;
  while (startAt + nextEighth * 0.5 * beatSec() < ac.currentTime + 0.12) {
    const n = nextEighth++;
    const t = Math.max(ac.currentTime, startAt + n * 0.5 * beatSec());
    if (!st.sound) continue;
    const beat = n / 2;
    if (st.once && beat >= runBeats()) continue;
    if (beat < 0) {
      if (n % 2 === 0) bongo(t, 520, 0.35, 0.08);
      continue;
    }
    const c = Math.floor(beat) % 8;
    guira(t, n % 2 === 0 ? 0.22 : 0.12);
    if (n % 2 === 0) {
      if (c === 0 || c === 4) {
        bongo(t, 75, 0.6, 0.28);
        bongo(t, 210, 0.35);
      } else if (c === 3 || c === 7) bongo(t, 400, 0.45, 0.1);
      else bongo(t, 270, 0.32);
    }
  }
}

function toggle(): void {
  ensureAudio();
  if (ac?.state === 'suspended') void ac.resume().catch(() => {});
  if (st.playing) {
    st.beat = Math.max(0, curBeat());
    st.playing = false;
    $('play').textContent = 'Play';
  } else {
    const b = !st.started || st.beat <= 0.05 || st.beat >= model.L - 0.05 || st.once ? -4 : st.beat;
    st.started = true;
    finished = false;
    st.beat = b;
    restartClock(b);
    st.playing = true;
    trail = [];
    $('play').textContent = 'Pause';
  }
}
$('play').addEventListener('click', toggle);
addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !/INPUT|SELECT|BUTTON|A/.test((document.activeElement as HTMLElement | null)?.tagName ?? '')) {
    e.preventDefault();
    toggle();
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && st.playing) toggle();
});

/* ---------------- Bild für Bild ---------------- */

function draw(): void {
  if (!model) return;
  const b = st.playing ? curBeat() : st.beat;
  // Aufnahme-Modus: nach der festgelegten Zahl Durchgänge anhalten
  if (st.playing && st.once && b >= runBeats()) {
    st.playing = false;
    st.started = false;
    st.beat = 0;
    finished = true;
    $('play').textContent = 'Play';
    $('cueCount').textContent = '✓';
    $('cueText').textContent = 'Done. Stop the recording.';
    $('cueNext').textContent = '';
    return;
  }
  if (finished && !st.playing) return;
  const count = b < 0;
  if (st.playing && !count) st.beat = b;
  const tl = count ? -0.001 : ((b % model.L) + model.L) % model.L;
  const P = pose(tl, count || !st.playing);
  drawFront(P);
  drawSide(P);
  drawFloor(P, tl);
  drawKneeChart(tl, count);
  meter(P);
  if (count) {
    $('cueCount').textContent = String(Math.floor(b) + 9);
    $('cueText').textContent = 'Get ready';
    $('cueNext').textContent = `Weight on the ${model.base[0].f === 'L' ? 'right' : 'left'} foot`;
  } else {
    let i = model.base.findIndex((m) => m.tLand > tl - 0.5);
    if (i < 0) i = 0;
    const m = model.base[i];
    const n = model.base[(i + 1) % model.base.length];
    const run = st.once && st.playing ? ` · run ${Math.floor(b / model.L) + 1} of ${repeats()}` : '';
    $('cueCount').textContent = countLabel(m.tLand);
    $('cueText').textContent = st.playing || st.beat > 0 ? cueFor(m) : 'Press play';
    $('cueNext').textContent = `${model.L > 8 ? `Bar ${Math.floor(tl / 8) + 1} of ${model.L / 8}${run} · ` : run ? `${run.slice(3)} · ` : ''}Next: ${countLabel(n.tLand)} · ${cueFor(n)}`;
    if (i !== lastRow) {
      document.querySelectorAll<HTMLTableRowElement>('#steps tr').forEach((r) => r.classList.toggle('on', Number(r.dataset.i) === i));
      lastRow = i;
    }
  }
  const cb = count ? -1 : Math.floor(tl + 0.5) % model.L;
  if ($('beats').dataset.key !== `${Math.floor(Math.max(0, cb) / 8)}:${cb}`) renderBeats(count ? -1 : tl);
}

function loop(): void {
  schedule();
  draw();
  requestAnimationFrame(loop);
}
selectEx(st.ex);
requestAnimationFrame(loop);
