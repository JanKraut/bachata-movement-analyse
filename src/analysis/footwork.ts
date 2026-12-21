/**
 * Choreografie- und Fußarbeit-Analyse (Bachata Tradicional).
 *
 * Ablauf:
 * 1. Bein-Identität über die Zeit verfolgen (gekreuzte Füße beim Hook dürfen
 *    links/rechts nicht vertauschen).
 * 2. Schritte erkennen: Ein Fuß schwingt und setzt auf. Ob Gewicht übernommen
 *    wurde (Schritt) oder nur angetippt (Tap), folgt daraus, welcher Fuß sich
 *    als Nächstes bewegt: Nach einem Tap bewegt sich derselbe Fuß weiter.
 * 3. Schüler und Referenz per DTW zeitlich angleichen (Tempo, Start), die
 *    Abbildung glätten und Schritt für Schritt vergleichen.
 */
import { TimeMap, dtw, linearAlign } from './dtw';
import type { BeatInfo } from './cycle';
import { cleanTrack, movingAverage, type CleanTrack } from './signal';
import { LM, type Landmark, type PoseFrame, type PoseTrack } from './types';

export type Foot = 'L' | 'R';
export type StepKind = 'step' | 'tap';
export type Placement = 'side' | 'forward' | 'back' | 'together' | 'cross-front' | 'cross-behind' | 'cross';

/**
 * Wie stark sich ein Schritt nach vorn im Bild nach unten verschiebt (Bildhöhe in
 * Rumpflängen pro Rumpflänge Schritt). Annahme für eine Kamera etwa auf Kniehöhe;
 * muss an echten Videos kalibriert werden.
 */
export const DEPTH_GAIN = 0.25;

/** Schwellen der Fußgeschwindigkeit bei normalem Tempo in Rumpflängen pro Sekunde */
const V_HIGH = 0.8;
const V_LOW = 0.3;
/** Typisches Verhältnis Beinlänge (Hüfte bis Knöchel) zu Rumpflänge (Schulter- bis Hüftmitte) */
export const LEG_PER_TORSO = 1.73;

/** Mindestweg eines Schritts in Rumpflängen */
const MIN_TRAVEL = 0.1;

export interface Step {
  foot: Foot;
  kind: StepKind;
  /** Zeitpunkt des Aufsetzens (s) */
  t: number;
  /** Beginn der Schwungphase (s) */
  tLift: number;
  /** Frame-Index des Aufsetzens */
  i: number;
  /** Seitliche Lage zum anderen Fuß, positiv = nach außen (zur eigenen Seite) */
  lateral: number;
  /** Lage nach vorn zum anderen Fuß (Rumpflängen), positiv = vorn */
  fwd: number;
  placement: Placement;
}

export interface FootSeries {
  t: Float64Array;
  /** Tänzerkoordinaten in Rumpflängen: X positiv = zur linken Seite des Tänzers, F positiv = nach vorn */
  lx: Float64Array;
  lf: Float64Array;
  rx: Float64Array;
  rf: Float64Array;
  hipX: Float64Array;
  hipF: Float64Array;
  speedL: Float64Array;
  speedR: Float64Array;
  /** Bildhöhe der Füße in Rumpflängen (größer = weiter unten im Bild) */
  ly: Float64Array;
  ry: Float64Array;
}

export interface FootworkAnalysis {
  track: PoseTrack;
  clean: CleanTrack;
  /**
   * Körpermaß in Pixeln, auf das alle Längen bezogen werden: Beinlänge / LEG_PER_TORSO.
   * Bei üblichen Proportionen entspricht das etwa der Rumpflänge. Bezug ist das Bein,
   * weil Schrittgrößen vor allem von der Beinlänge abhängen.
   */
  unit: number;
  /** Mediane Rumpflänge in Pixeln (nur zur Information) */
  torso: number;
  /** +1 = Bildrechts ist die linke Seite des Tänzers */
  sx: number;
  series: FootSeries;
  steps: Step[];
  /** Bereich mit Fußarbeit (s) */
  range: [number, number];
  /** Wie oft die Bein-Zuordnung korrigiert wurde */
  identityFixes: number;
}

export class FootworkError extends Error {}

export interface FootworkOptions {
  /** Video ist gespiegelt (Selfie-Kamera) */
  mirrored?: boolean;
}

export function analyzeFootwork(raw: PoseTrack, opts: FootworkOptions = {}): FootworkAnalysis {
  const sx = (raw.view === 'front' ? 1 : -1) * (opts.mirrored ? -1 : 1);
  const { track, fixes } = fixLegIdentity(raw, sx);
  // Wenig glätten: Die Standphase zwischen Tap und nächstem Schritt ist kurz.
  const clean = cleanTrack(track, { smoothSec: 0.07 });
  const validCount = clean.valid.reduce((a, b) => a + b, 0);
  if (validCount < track.fps * 3) {
    throw new FootworkError(
      'Too few frames with the full body detected. Are your whole body and both feet in frame and well lit?',
    );
  }
  const torso = medianTorso(clean);
  const leg = legLength(clean);
  const unit = leg > 0 ? leg / LEG_PER_TORSO : torso;
  const series = buildSeries(clean, unit, sx, raw.view === 'front' ? 1 : -1);
  const steps = detectSteps(series);
  if (steps.length < 4) {
    throw new FootworkError(
      `Only ${steps.length} step${steps.length === 1 ? '' : 's'} detected. If the video shows a basic step mostly in place, ` +
        'choose “Hip movement” at the top. Otherwise check that both feet are clearly visible (camera at knee height, nothing in front of the feet).',
    );
  }
  const range: [number, number] = [
    Math.max(series.t[0], steps[0].tLift - 0.5),
    Math.min(series.t[series.t.length - 1], steps[steps.length - 1].t + 0.5),
  ];
  return { track, clean, unit, torso, sx, series, steps, range, identityFixes: fixes };
}

/* ------------------------------------------------------------------ */
/* 1. Bein-Identität                                                    */
/* ------------------------------------------------------------------ */

const LEG_PAIRS: [number, number][] = [
  [LM.L_KNEE, LM.R_KNEE],
  [LM.L_ANKLE, LM.R_ANKLE],
  [LM.L_HEEL, LM.R_HEEL],
  [LM.L_FOOT, LM.R_FOOT],
];
const FOOT_POINTS = { L: [LM.L_ANKLE, LM.L_HEEL, LM.L_FOOT], R: [LM.R_ANKLE, LM.R_HEEL, LM.R_FOOT] };

function rawFoot(lm: Landmark[], side: Foot, w: number, h: number): [number, number] | null {
  let x = 0;
  let y = 0;
  let c = 0;
  for (const k of FOOT_POINTS[side]) {
    const p = lm[k];
    if (!p || p.v < 0.3) continue;
    x += p.x * w;
    y += p.y * h;
    c++;
  }
  return c ? [x / c, y / c] : null;
}

/**
 * Ordnet die Beine über Kontinuität zu statt über das Label des Modells oder die
 * Lage im Bild: Der Fuß, der am besten zur vorhergesagten Position passt, behält
 * seine Identität – auch wenn die Füße sich kreuzen.
 */
export function fixLegIdentity(track: PoseTrack, sx: number): { track: PoseTrack; fixes: number } {
  const { width: w, height: h } = track;
  const frames: PoseFrame[] = [];
  let fixes = 0;
  let state: { l: [number, number]; r: [number, number]; vl: [number, number]; vr: [number, number]; i: number } | null =
    null;
  // Wie lange (Frames) wir dem Modell schon widersprechen, obwohl die Füße normal nebeneinander stehen
  let disagreeRun = 0;
  const maxGapFrames = Math.round(track.fps * 0.5);
  const torsoPx = rawTorso(track);
  // Dem Modell-Label wird ein kleiner Vorschuss gegeben: getauscht wird nur, wenn die
  // vertauschte Zuordnung deutlich besser zur Bewegung passt (gegen Flackern durch Rauschen).
  const prior = 0.03 * torsoPx;
  // Sind die Labels im ganzen Video seitenverkehrt (gespiegeltes Video, Rückenansicht verwechselt)?
  // Dann zuerst alle tauschen, damit der Vorschuss in die richtige Richtung wirkt.
  let agree = 0;
  let disagree = 0;
  for (const f of track.frames) {
    const a = f.lm && rawFoot(f.lm, 'L', w, h);
    const b = f.lm && rawFoot(f.lm, 'R', w, h);
    if (!a || !b || Math.abs(a[0] - b[0]) < 0.3 * torsoPx) continue;
    if (sx * a[0] > sx * b[0]) agree++;
    else disagree++;
  }
  const invertAll = disagree > agree;

  track.frames.forEach((f, i) => {
    if (!f.lm) {
      frames.push(f);
      return;
    }
    let lm = invertAll ? swapLegs(f.lm) : f.lm;
    if (invertAll) fixes++;
    let a = rawFoot(lm, 'L', w, h);
    let b = rawFoot(lm, 'R', w, h);
    if (!a || !b) {
      frames.push(f);
      return;
    }
    if (!state || i - state.i > maxGapFrames) {
      // Neustart: linker Fuß des Tänzers liegt auf seiner linken Seite.
      const aIsLeft = sx * a[0] >= sx * b[0];
      if (!aIsLeft) {
        lm = swapLegs(lm);
        [a, b] = [b, a];
        if (state) fixes++;
      }
      state = { l: a, r: b, vl: [0, 0], vr: [0, 0], i };
      frames.push({ t: f.t, lm });
      return;
    }
    const gap = i - state.i;
    const pl: [number, number] = [state.l[0] + state.vl[0] * gap, state.l[1] + state.vl[1] * gap];
    const pr: [number, number] = [state.r[0] + state.vr[0] * gap, state.r[1] + state.vr[1] * gap];
    const keep = d2(a, pl) + d2(b, pr);
    const swap = (d2(a, pr) + d2(b, pl) + prior) / 0.7;
    // Modell-Zuordnung sieht natürlich aus: linker Fuß deutlich auf der linken Seite
    const modelNatural = sx * (a[0] - b[0]) > 0.3 * torsoPx;
    if (swap < keep) {
      disagreeRun = modelNatural ? disagreeRun + gap : 0;
      if (disagreeRun > track.fps) {
        // Länger als 1 s widersprochen, obwohl das Modell plausibel ist: Wir haben uns verloren.
        disagreeRun = 0;
      } else {
        lm = swapLegs(lm);
        [a, b] = [b, a];
        fixes++;
      }
    } else disagreeRun = 0;
    // Konstante Geschwindigkeit aus dem letzten Schritt (reagiert schnell, auch bei 15 Bildern/s)
    const vel = (p: [number, number], q: [number, number], v: [number, number]): [number, number] => [
      0.2 * v[0] + (0.8 * (p[0] - q[0])) / gap,
      0.2 * v[1] + (0.8 * (p[1] - q[1])) / gap,
    ];
    state = { l: a, r: b, vl: vel(a, state.l, state.vl), vr: vel(b, state.r, state.vr), i };
    frames.push({ t: f.t, lm });
  });
  return { track: { ...track, frames }, fixes };
}

/** Rumpflänge in Pixeln direkt aus den Rohdaten (Median über alle Frames). */
function rawTorso(track: PoseTrack): number {
  const v: number[] = [];
  for (const f of track.frames) {
    const lm = f.lm;
    if (!lm) continue;
    const pts = [LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP].map((k) => lm[k]);
    if (pts.some((p) => !p || p.v < 0.5)) continue;
    const sx = ((pts[0].x + pts[1].x) / 2) * track.width;
    const sy = ((pts[0].y + pts[1].y) / 2) * track.height;
    const hx = ((pts[2].x + pts[3].x) / 2) * track.width;
    const hy = ((pts[2].y + pts[3].y) / 2) * track.height;
    v.push(Math.hypot(sx - hx, sy - hy));
  }
  v.sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : Math.min(track.width, track.height) / 5;
}

function swapLegs(lm: Landmark[]): Landmark[] {
  const out = lm.slice();
  for (const [l, r] of LEG_PAIRS) [out[l], out[r]] = [lm[r], lm[l]];
  return out;
}

const d2 = (p: [number, number], q: [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1]);

/* ------------------------------------------------------------------ */
/* 2. Zeitreihen und Schritte                                           */
/* ------------------------------------------------------------------ */

function medianTorso(c: CleanTrack): number {
  const v: number[] = [];
  for (let i = 0; i < c.t.length; i++) {
    if (!c.valid[i]) continue;
    const sx = (c.x[LM.L_SHOULDER][i] + c.x[LM.R_SHOULDER][i]) / 2;
    const sy = (c.y[LM.L_SHOULDER][i] + c.y[LM.R_SHOULDER][i]) / 2;
    const hx = (c.x[LM.L_HIP][i] + c.x[LM.R_HIP][i]) / 2;
    const hy = (c.y[LM.L_HIP][i] + c.y[LM.R_HIP][i]) / 2;
    v.push(Math.hypot(sx - hx, sy - hy));
  }
  v.sort((a, b) => a - b);
  return v.length ? Math.max(1, v[Math.floor(v.length / 2)]) : 1;
}

/**
 * Beinlänge Hüfte–Knöchel in Pixeln. Oberes Quartil über alle Frames, weil gebeugte Knie
 * die Strecke verkürzen; so kommt sie dem gestreckten Bein nahe.
 */
function legLength(c: CleanTrack): number {
  const v: number[] = [];
  for (let i = 0; i < c.t.length; i++) {
    if (!c.valid[i]) continue;
    const l = Math.hypot(c.x[LM.L_HIP][i] - c.x[LM.L_ANKLE][i], c.y[LM.L_HIP][i] - c.y[LM.L_ANKLE][i]);
    const r = Math.hypot(c.x[LM.R_HIP][i] - c.x[LM.R_ANKLE][i], c.y[LM.R_HIP][i] - c.y[LM.R_ANKLE][i]);
    if (Number.isFinite(l) && Number.isFinite(r)) v.push((l + r) / 2);
  }
  v.sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length * 0.75)] : 0;
}

function footPoint(c: CleanTrack, side: Foot, i: number): [number, number] {
  let x = 0;
  let y = 0;
  let n = 0;
  for (const k of FOOT_POINTS[side]) {
    if (Number.isFinite(c.x[k][i]) && Number.isFinite(c.y[k][i])) {
      x += c.x[k][i];
      y += c.y[k][i];
      n++;
    }
  }
  return n ? [x / n, y / n] : [NaN, NaN];
}

function buildSeries(c: CleanTrack, unit: number, sx: number, fs: number): FootSeries {
  const torso = unit;
  const n = c.t.length;
  const mk = () => new Float64Array(n).fill(NaN);
  const s: FootSeries = {
    t: c.t, lx: mk(), lf: mk(), rx: mk(), rf: mk(), hipX: mk(), hipF: mk(), speedL: mk(), speedR: mk(), ly: mk(), ry: mk(),
  };
  const X = (px: number) => (sx * px) / torso;
  const F = (py: number) => (fs * py) / torso / DEPTH_GAIN;
  for (let i = 0; i < n; i++) {
    const l = footPoint(c, 'L', i);
    const r = footPoint(c, 'R', i);
    s.lx[i] = X(l[0]);
    s.lf[i] = F(l[1]);
    s.rx[i] = X(r[0]);
    s.rf[i] = F(r[1]);
    s.ly[i] = l[1] / torso;
    s.ry[i] = r[1] / torso;
    s.hipX[i] = X((c.x[LM.L_HIP][i] + c.x[LM.R_HIP][i]) / 2);
    s.hipF[i] = F((c.y[LM.L_HIP][i] + c.y[LM.R_HIP][i]) / 2);
  }
  // Geschwindigkeit im Bild (seitlich und Bildhöhe, ohne Tiefenverstärkung), Rumpflängen/s.
  // Vorher Ausreißer per Median entfernen und leicht glätten: Die Fußpunkte des Modells zittern.
  const fps = fpsOf(c.t);
  const win = fps >= 25 ? 3 : 1;
  const sm = (v: Float64Array) => movingAverage(median3(v), win);
  const speed = (xs: Float64Array, fsr: Float64Array) => {
    const xsS = sm(xs);
    const ysS = sm(Float64Array.from(fsr, (f) => f * DEPTH_GAIN));
    const v = new Float64Array(n).fill(NaN);
    for (let i = 1; i < n - 1; i++) {
      const dt = c.t[i + 1] - c.t[i - 1];
      const dx = xsS[i + 1] - xsS[i - 1];
      const dy = ysS[i + 1] - ysS[i - 1];
      if (dt > 0 && Number.isFinite(dx) && Number.isFinite(dy)) v[i] = Math.hypot(dx, dy) / dt;
    }
    return v;
  };
  s.speedL = speed(s.lx, s.lf);
  s.speedR = speed(s.rx, s.rf);
  s.ly = sm(s.ly);
  s.ry = sm(s.ry);
  return s;
}

/** Gleitender Median über 3 Werte (entfernt einzelne Ausreißer), NaN-tolerant. */
function median3(a: Float64Array): Float64Array {
  const out = Float64Array.from(a);
  for (let i = 1; i < a.length - 1; i++) {
    const w = [a[i - 1], a[i], a[i + 1]].filter(Number.isFinite);
    if (w.length === 3) out[i] = w.sort((x, y) => x - y)[1];
  }
  return out;
}

/**
 * Schwellen für „Fuß bewegt sich“ / „Fuß steht“. Beim langsamen Üben schwingen die Füße
 * langsamer, deshalb richten sie sich nach dem üblichen Schwungtempo im Video (höchstens die
 * festen Werte), bei verrauschten Daten nach dem Ruherauschen (unteres Quartil).
 */
function speedThresholds(s: FootSeries): { high: number; low: number } {
  const all = [...s.speedL, ...s.speedR].filter(Number.isFinite).sort((a, b) => a - b);
  const q = (p: number) => (all.length ? all[Math.floor((all.length - 1) * p)] : 0);
  const pace = clamp((0.45 * q(0.93)) / V_HIGH, 0.2, 1);
  const low = Math.max(V_LOW * pace, 2.5 * q(0.25));
  return { low, high: Math.max(V_HIGH * pace, 2 * low) };
}

export function detectSteps(s: FootSeries): Step[] {
  const raw: Omit<Step, 'kind'>[] = [];
  const { high, low } = speedThresholds(s);
  for (const foot of ['L', 'R'] as Foot[]) {
    const v = foot === 'L' ? s.speedL : s.speedR;
    const xs = foot === 'L' ? s.lx : s.rx;
    const fsr = foot === 'L' ? s.lf : s.rf;
    const ys = foot === 'L' ? s.ly : s.ry;
    let swingFrom = -1;
    for (let i = 0; i < v.length; i++) {
      if (!Number.isFinite(v[i])) {
        swingFrom = -1;
        continue;
      }
      if (swingFrom < 0 && v[i] > high) {
        let k = i;
        while (k > 0 && Number.isFinite(v[k - 1]) && v[k - 1] >= low) k--;
        swingFrom = k;
      } else if (swingFrom >= 0 && v[i] < low && !isApex(ys, i, fpsOf(s.t), Math.max(0.25, 0.8 * (s.t[i] - s.t[swingFrom])))) {
        // Größte Auslenkung während des Schwungs (ein Tap am Platz hebt nur kurz an)
        let travel = 0;
        for (let k = swingFrom; k <= i; k++) {
          const d = Math.hypot(xs[k] - xs[swingFrom], (fsr[k] - fsr[swingFrom]) * DEPTH_GAIN);
          if (d > travel) travel = d;
        }
        if (travel >= MIN_TRAVEL) {
          raw.push({ foot, t: s.t[i], tLift: s.t[swingFrom], i, lateral: 0, fwd: 0, placement: 'together' });
        }
        swingFrom = -1;
      }
    }
  }
  raw.sort((a, b) => a.t - b.t);
  const fps = fpsOf(s.t);
  // Platzierung am Ende der Standphase messen (kurz bevor derselbe Fuß wieder losgeht,
  // höchstens 0,3 s nach dem Aufsetzen): Vor/zurück ist im Bild nur eine kleine
  // Höhenänderung, der Fuß wirkt daher oft schon „stehend“, bevor er ganz angekommen ist.
  for (const st of raw) {
    // Fenster endet, bevor sich einer der beiden Füße wieder bewegt
    const liftIdx = (o?: Omit<Step, 'kind'>) => (o ? Math.round((o.tLift - s.t[0]) * fps) - 1 : s.t.length - 1);
    const nextOwn = raw.find((o) => o.foot === st.foot && o.t > st.t);
    const nextOther = raw.find((o) => o.foot !== st.foot && o.tLift > st.t);
    const jMax = Math.max(st.i, Math.min(liftIdx(nextOwn), liftIdx(nextOther), st.i + Math.round(0.3 * fps), s.t.length - 1));
    const [xs, fsr, ox, of] = st.foot === 'L' ? [s.lx, s.lf, s.rx, s.rf] : [s.rx, s.rf, s.lx, s.lf];
    // Fußposition: Median über die Standphase (gegen das Zittern der Fußpunkte).
    // Bezug: das Standbein während des Schwungs (es trägt dann sicher das Gewicht und
    // steht still; beim Aufsetzen kann es schon zum nächsten Schritt starten).
    const idx = (t: number) => Math.max(0, Math.min(s.t.length - 1, Math.round((t - s.t[0]) * fps)));
    const a0 = idx(st.tLift + 0.25 * (st.t - st.tLift));
    const a1 = Math.max(a0, idx(st.tLift + 0.75 * (st.t - st.tLift)));
    const dx = medianRange(xs, st.i, jMax) - medianRange(ox, a0, a1);
    st.lateral = st.foot === 'L' ? dx : -dx;
    st.fwd = medianRange(fsr, st.i, jMax) - medianRange(of, a0, a1);
    st.placement = classifyPlacement(st.lateral, st.fwd);
  }
  return raw.map((st, k) => {
    const next = raw.slice(k + 1).find((o) => o.tLift >= st.t - 0.02);
    // Bewegt sich danach der andere Fuß, muss Gewicht übernommen worden sein.
    if (next && next.foot !== st.foot) return { ...st, kind: 'step' as StepKind };
    // Derselbe Fuß bewegt sich weiter (oder es ist der letzte Schritt): Tap oder
    // Rock-Step (Gewichtswechsel am Platz). Entscheidet die Hüfte: Wandert sie über
    // den aufgesetzten Fuß, war es ein Schritt.
    const nextLift = next ? Math.round((next.tLift - s.t[0]) * fps) : s.t.length;
    const j = Math.min(st.i + Math.round(0.2 * fps), Math.max(st.i, nextLift - 1), s.t.length - 1);
    const fx = st.foot === 'L' ? s.lx[j] : s.rx[j];
    const ox = st.foot === 'L' ? s.rx[j] : s.lx[j];
    const dx = fx - ox;
    if (!(Math.abs(dx) >= 0.2)) return { ...st, kind: 'step' as StepKind };
    const w = (s.hipX[j] - ox) / dx;
    return { ...st, kind: (w > 0.45 ? 'step' : 'tap') as StepKind };
  });
}

/**
 * Kurzer Stillstand in der Luft (höchster Punkt beim Anheben) statt Aufsetzen:
 * Der Fuß sinkt kurz darauf (0,25 s, bei langsamem Tanzen länger) noch deutlich nach unten.
 */
function isApex(ys: Float64Array, i: number, fps: number, windowSec: number): boolean {
  const end = Math.min(ys.length - 1, i + Math.ceil(windowSec * fps));
  let lowest = ys[i];
  for (let k = i + 1; k <= end; k++) if (ys[k] > lowest) lowest = ys[k];
  return lowest - ys[i] > 0.05;
}

function medianRange(a: Float64Array, i0: number, i1: number): number {
  const v: number[] = [];
  for (let k = i0; k <= i1; k++) if (Number.isFinite(a[k])) v.push(a[k]);
  return v.length ? median(v) : NaN;
}

function fpsOf(t: ArrayLike<number>): number {
  return t.length > 1 ? (t.length - 1) / (t[t.length - 1] - t[0] || 1) : 30;
}

export function classifyPlacement(lateral: number, fwd: number): Placement {
  if (lateral < -0.05) return fwd > 0.15 ? 'cross-front' : fwd < -0.15 ? 'cross-behind' : 'cross';
  if (Math.abs(fwd) > 0.3 && Math.abs(fwd) > lateral * 0.8) return fwd > 0 ? 'forward' : 'back';
  if (lateral < 0.45 && Math.abs(fwd) <= 0.3) return 'together';
  return 'side';
}

export function placementText(p: Placement): string {
  return {
    side: 'a step to the side',
    forward: 'a step forward',
    back: 'a step back',
    together: 'feet together',
    'cross-front': 'crossing in front',
    'cross-behind': 'crossing behind',
    cross: 'crossing over',
  }[p];
}

const isCross = (p: Placement) => p.startsWith('cross');

/* ------------------------------------------------------------------ */
/* 3. Vergleich                                                         */
/* ------------------------------------------------------------------ */

export type MatchStatus = 'ok' | 'missing' | 'wrong-foot';

export interface StepMatch {
  ref: Step;
  stu: Step | null;
  status: MatchStatus;
  /** Erwartete Zeit im Schülervideo */
  expected: number;
  /** Abweichung Schüler − erwartet (s), positiv = zu spät */
  dt: number;
  /** Abweichung relativ zu den Nachbarschritten (lokale Verschiebung herausgerechnet) */
  dtLocal: number;
  /** Abstand der Fußplatzierung (Rumpflängen) */
  placeErr: number;
  placementOk: boolean;
  kindOk: boolean;
  timingScore: number;
  placementScore: number;
  score: number;
  count: string;
}

export interface ChoreoFeedback {
  level: 'good' | 'warn' | 'bad' | 'info';
  text: string;
  /** Zeit im Schülervideo zum Hinspringen */
  t?: number;
  /** Zusammenfassung, kein Hinweis zum Üben */
  summary?: boolean;
}

export interface ChoreoComparison {
  map: TimeMap;
  matches: StepMatch[];
  extras: Step[];
  overall: number;
  stepsScore: number;
  timing: number;
  placement: number;
  beatLen: number;
  firstCount: number;
  countsAssumed: boolean;
  /** Toleranz für das Timing (s) */
  timingTol: number;
  mirroredSuspected: boolean;
  feedback: ChoreoFeedback[];
  /** Rhythmus im Vergleich zur Referenz: nur zur Information, zählt nicht zum Score */
  rhythm: ChoreoFeedback[];
  warnings: string[];
}

const GRID_FPS = 10;

export function compareFootwork(ref: FootworkAnalysis, stu: FootworkAnalysis, beat?: BeatInfo): ChoreoComparison {
  const cmp = compareCore(ref, stu, beat);
  // Gespiegelt getanzt oder mit der Selfie-Kamera gefilmt? Dann passt die gespiegelte Fassung viel besser.
  const alt = compareCore(ref, mirrorAnalysis(stu), beat);
  cmp.mirroredSuspected = alt.overall >= 60 && alt.overall > cmp.overall + 15;
  cmp.feedback = buildFeedback(cmp);
  cmp.rhythm = buildRhythm(cmp);
  cmp.warnings = buildWarnings(ref, stu, cmp);
  return cmp;
}

/** Schüleranalyse seitenverkehrt: linker und rechter Fuß tauschen, links/rechts gespiegelt. */
export function mirrorAnalysis(a: FootworkAnalysis): FootworkAnalysis {
  const s = a.series;
  const neg = (v: Float64Array) => Float64Array.from(v, (x) => -x);
  const other = (f: Foot): Foot => (f === 'L' ? 'R' : 'L');
  return {
    ...a,
    sx: -a.sx,
    series: {
      t: s.t,
      lx: neg(s.rx),
      lf: s.rf,
      rx: neg(s.lx),
      rf: s.lf,
      hipX: neg(s.hipX),
      hipF: s.hipF,
      speedL: s.speedR,
      speedR: s.speedL,
      ly: s.ry,
      ry: s.ly,
    },
    steps: a.steps.map((st) => ({ ...st, foot: other(st.foot) })),
  };
}

function compareCore(ref: FootworkAnalysis, stu: FootworkAnalysis, beat?: BeatInfo): ChoreoComparison {
  // Beat-Raster: aus den Angaben oder aus den Schrittabständen der Referenz geschätzt
  const est = estimateBeat(ref.steps);
  const beatLen = beat ? 60 / beat.bpm : est.beatLen;
  const firstCount = beat ? beat.firstCountSec : est.firstCount;
  const countsAssumed = !beat;

  // Zeitliche Angleichung
  const ga = grid(ref);
  const gb = grid(stu);
  const stats = dimStats(ga.feat);
  const za = ga.feat.map((v) => normalize(v, stats));
  const zb = gb.feat.map((v) => normalize(v, stats));
  // 1. Tempo und Start fürs ganze Video, 2. feine Angleichung in einem engen Korridor darum
  const lin = linearAlign(za, zb);
  const { path } = dtw(za, zb, {
    center: (i) => lin.a * i + lin.b,
    band: Math.max(3, Math.round(1.5 * beatLen * GRID_FPS)),
    skewPenalty: 0.3,
  });
  const map = TimeMap.fromPath(path, ga.t, gb.t, Math.max(3, 8 * beatLen));

  // Schritte zuordnen
  const timingTol = Math.min(0.25, 0.5 * beatLen);
  const used = new Set<Step>();
  const matches: StepMatch[] = [];
  for (const r of ref.steps) {
    const expected = map.toStu(r.t);
    const win = 0.6 * beatLen * map.slopeAt(r.t);
    const near = stu.steps.filter((s) => !used.has(s) && Math.abs(s.t - expected) <= win);
    const same = near.filter((s) => s.foot === r.foot).sort((a, b) => Math.abs(a.t - expected) - Math.abs(b.t - expected));
    const count = countLabel(r.t, firstCount, beatLen);
    if (same.length) {
      const s = same[0];
      used.add(s);
      matches.push(scoreMatch(r, s, expected, count, timingTol));
    } else {
      matches.push({
        ref: r,
        stu: null,
        status: near.length ? 'wrong-foot' : 'missing',
        expected,
        dt: 0,
        dtLocal: 0,
        placeErr: 0,
        placementOk: false,
        kindOk: false,
        timingScore: 0,
        placementScore: 0,
        score: 0,
        count,
      });
    }
  }
  // Falscher Fuß: den Schritt mit dem anderen Fuß als benutzt markieren
  for (const m of matches) {
    if (m.status !== 'wrong-foot') continue;
    const win = 0.6 * beatLen * map.slopeAt(m.ref.t);
    const other = stu.steps
      .filter((s) => !used.has(s) && Math.abs(s.t - m.expected) <= win)
      .sort((a, b) => Math.abs(a.t - m.expected) - Math.abs(b.t - m.expected))[0];
    if (other) {
      used.add(other);
      m.stu = other;
      m.dt = other.t - m.expected;
      m.score = 0.25;
    } else m.status = 'missing';
  }
  // Einzelne Ausreißer relativ zu den Nachbarschritten bewerten (±6 Schläge):
  // Die geglättete Zeitachse kann lokal ein paar Hundertstel daneben liegen.
  const okAll = matches.filter((m) => m.status === 'ok');
  for (const m of okAll) {
    const nb = okAll.filter((o) => o !== m && Math.abs(o.ref.t - m.ref.t) <= 6 * beatLen).map((o) => o.dt);
    const local = nb.length >= 4 ? median(nb) : 0;
    m.dtLocal = m.dt - local;
    m.timingScore = clamp(1 - Math.max(0, Math.abs(m.dtLocal) - 0.06) / timingTol, 0, 1);
  }
  const [s0, s1] = [map.toStu(ref.range[0]), map.toStu(ref.range[1])];
  const extras = stu.steps.filter((s) => !used.has(s) && s.t >= s0 && s.t <= s1);

  const ok = matches.filter((m) => m.status === 'ok');
  const n = matches.length || 1;
  const stepsScore = (100 * ok.length) / n;
  const timing = ok.length ? (100 * ok.reduce((a, m) => a + m.timingScore, 0)) / ok.length : 0;
  const placement = ok.length ? (100 * ok.reduce((a, m) => a + m.placementScore, 0)) / ok.length : 0;
  const extraPenalty = Math.min(0.2, (0.5 * extras.length) / n);
  const overall = Math.max(0, (100 * matches.reduce((a, m) => a + m.score, 0)) / n - 100 * extraPenalty);
  return {
    map,
    matches,
    extras,
    overall,
    stepsScore,
    timing,
    placement,
    beatLen,
    firstCount,
    countsAssumed,
    timingTol,
    mirroredSuspected: false,
    feedback: [],
    rhythm: [],
    warnings: [],
  };
}

function scoreMatch(r: Step, s: Step, expected: number, count: string, tol: number): StepMatch {
  const dt = s.t - expected;
  const timingScore = clamp(1 - Math.max(0, Math.abs(dt) - 0.06) / tol, 0, 1);
  const placeErr = Math.hypot(s.lateral - r.lateral, (s.fwd - r.fwd) * 0.7);
  const placementOk = samePlacementFamily(r.placement, s.placement);
  let placementScore = clamp(1 - Math.max(0, placeErr - 0.12) / 0.5, 0, 1);
  if (!placementOk) placementScore = Math.min(placementScore, 0.35);
  const kindOk = r.kind === s.kind;
  const score = stepScore(placementScore, kindOk, placementOk);
  return { ref: r, stu: s, status: 'ok', expected, dt, dtLocal: dt, placeErr, placementOk, kindOk, timingScore, placementScore, score, count };
}

/** Gesamtwert eines Schritts, ohne Timing (das hat eine eigene Auswertung, siehe timing.ts); ein echter Fehler (falsche Platzierung, Tap/Schritt verwechselt) ist nie „gut“. */
function stepScore(placement: number, kindOk: boolean, placementOk: boolean): number {
  let s = 0.67 * placement + 0.33 * (kindOk ? 1 : 0.3);
  if (!kindOk) s = Math.min(s, 0.6);
  if (!placementOk) s = Math.min(s, 0.5);
  return s;
}

function samePlacementFamily(a: Placement, b: Placement): boolean {
  if (a === b) return true;
  if (isCross(a) && isCross(b)) return a === 'cross' || b === 'cross';
  return false;
}

/**
 * Schätzt das Beat-Raster aus den Schritten der Referenz: Jeder Schritt bekommt
 * fortlaufend eine ganze Schlagnummer, dann Ausgleichsgerade t = erste + Nummer · Länge.
 * Der erste Schritt gilt als „1“.
 */
export function estimateBeat(steps: Step[]): { beatLen: number; firstCount: number } {
  const ts = steps.map((s) => s.t);
  const intervals = ts.slice(1).map((t, k) => t - ts[k]).filter((d) => d > 0.15);
  let len = clamp(median(intervals) || 0.5, 0.3, 0.9);
  if (ts.length < 3) return { beatLen: len, firstCount: ts[0] ?? 0 };
  let first = ts[0];
  for (let iter = 0; iter < 3; iter++) {
    const ks = [0];
    for (let i = 1; i < ts.length; i++) ks.push(ks[i - 1] + Math.max(1, Math.round((ts[i] - ts[i - 1]) / len)));
    const n = ks.length;
    const mk = ks.reduce((a, b) => a + b, 0) / n;
    const mt = ts.reduce((a, b) => a + b, 0) / n;
    let sxy = 0;
    let sxx = 0;
    for (let i = 0; i < n; i++) {
      sxy += (ks[i] - mk) * (ts[i] - mt);
      sxx += (ks[i] - mk) ** 2;
    }
    if (!(sxx > 0)) break;
    len = clamp(sxy / sxx, 0.3, 0.9);
    first = mt - len * mk;
  }
  return { beatLen: len, firstCount: first };
}

/** Zählzeit als Text, z. B. "5" oder "3&" */
export function countLabel(t: number, firstCount: number, beatLen: number): string {
  const x = Math.round(((t - firstCount) / beatLen) * 2) / 2;
  const whole = Math.floor(x);
  const n = (((whole % 8) + 8) % 8) + 1;
  return x - whole >= 0.5 ? `${n}&` : String(n);
}

function grid(a: FootworkAnalysis): { t: Float64Array; feat: Float64Array[] } {
  const [t0, t1] = a.range;
  const n = Math.max(2, Math.floor((t1 - t0) * GRID_FPS) + 1);
  const t = new Float64Array(n);
  const feat: Float64Array[] = [];
  const s = a.series;
  const fps = a.track.fps;
  for (let g = 0; g < n; g++) {
    t[g] = t0 + g / GRID_FPS;
    const i = Math.max(0, Math.min(s.t.length - 1, Math.round(t[g] * fps)));
    feat.push(
      Float64Array.of(
        s.lx[i] - s.hipX[i],
        (s.lf[i] - s.hipF[i]) * 0.5,
        s.rx[i] - s.hipX[i],
        (s.rf[i] - s.hipF[i]) * 0.5,
        Math.min(4, s.speedL[i]) * 0.4,
        Math.min(4, s.speedR[i]) * 0.4,
      ),
    );
  }
  return { t, feat };
}

function dimStats(rows: Float64Array[]): { mean: number[]; std: number[] } {
  const d = rows[0]?.length ?? 0;
  const mean = new Array(d).fill(0);
  const std = new Array(d).fill(0);
  const cnt = new Array(d).fill(0);
  for (const r of rows) for (let k = 0; k < d; k++) if (Number.isFinite(r[k])) (mean[k] += r[k]), cnt[k]++;
  for (let k = 0; k < d; k++) mean[k] /= cnt[k] || 1;
  for (const r of rows) for (let k = 0; k < d; k++) if (Number.isFinite(r[k])) std[k] += (r[k] - mean[k]) ** 2;
  for (let k = 0; k < d; k++) std[k] = Math.max(0.08, Math.sqrt(std[k] / (cnt[k] || 1)));
  return { mean, std };
}

function normalize(v: Float64Array, st: { mean: number[]; std: number[] }): Float64Array {
  return Float64Array.from(v, (x, k) => (x - st.mean[k]) / st.std[k]);
}

/* ------------------------------------------------------------------ */
/* Feedback (English, user-facing)                                      */
/* ------------------------------------------------------------------ */

const footName = (f: Foot) => (f === 'L' ? 'left foot' : 'right foot');

export function formatTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

function at(m: StepMatch): string {
  return `Count ${m.count} at ${formatTime(m.stu?.t ?? m.expected)}`;
}

function buildFeedback(c: ChoreoComparison): ChoreoFeedback[] {
  const out: ChoreoFeedback[] = [];
  const ok = c.matches.filter((m) => m.status === 'ok');

  if (c.mirroredSuspected) {
    out.push({
      level: 'bad',
      text:
        'Most steps are done with the other foot than in the reference. Did you dance the sequence mirrored? ' +
        'If you filmed with the front (selfie) camera, the video is mirrored: tick “My video is mirrored” and analyse again.',
    });
  }

  const missing = c.matches.filter((m) => m.status === 'missing');
  const wrong = c.matches.filter((m) => m.status === 'wrong-foot');
  out.push({
    summary: true,
    level: missing.length + wrong.length === 0 ? 'good' : missing.length + wrong.length <= 2 ? 'warn' : 'bad',
    text: `${ok.length} of ${c.matches.length} steps match the reference${
      missing.length ? `, ${missing.length} missing` : ''
    }${wrong.length ? `, ${wrong.length} with the wrong foot` : ''}${c.extras.length ? `, ${c.extras.length} extra` : ''}.`,
  });

  // Schrittgröße
  for (const p of ['side', 'forward', 'back'] as Placement[]) {
    const pairs = ok.filter((m) => m.ref.placement === p && m.stu!.placement === p);
    if (pairs.length < 3) continue;
    const size = (s: Step) => (p === 'side' ? s.lateral : Math.abs(s.fwd));
    const ratio = pairs.reduce((a, m) => a + size(m.stu!), 0) / Math.max(1e-6, pairs.reduce((a, m) => a + size(m.ref), 0));
    if (ratio < 0.8 || ratio > 1.25) {
      const what = p === 'side' ? 'side steps' : p === 'forward' ? 'steps forward' : 'steps back';
      out.push({
        level: 'warn',
        text: `Your ${what} are ${ratio < 1 ? 'smaller' : 'bigger'} than the teacher’s (about ${Math.round(ratio * 100)}%).`,
      });
    }
  }

  // Einzelne Stellen, die schlimmsten zuerst
  const spots: (ChoreoFeedback & { sev: number })[] = [];
  if (!c.mirroredSuspected) {
    for (const m of wrong) {
      spots.push({
        level: 'bad',
        sev: 3,
        t: m.stu?.t ?? m.expected,
        text: `${at(m)}: the teacher steps with the ${footName(m.ref.foot)}, you use the other foot.`,
      });
    }
  }
  for (const m of missing) {
    spots.push({
      level: 'bad',
      sev: 2.5,
      t: m.expected,
      text: `${at(m)}: the teacher does ${m.ref.kind === 'tap' ? 'a tap' : 'a step'} with the ${footName(m.ref.foot)} here (${placementText(
        m.ref.placement,
      )}); no matching step found.`,
    });
  }
  for (const m of ok) {
    if (!m.placementOk) {
      spots.push({
        level: 'bad',
        sev: 2 + (1 - m.placementScore),
        t: m.stu!.t,
        text: `${at(m)} (${footName(m.ref.foot)}): should be ${placementText(m.ref.placement)}, yours is ${placementText(m.stu!.placement)}.`,
      });
    }
    if (!m.kindOk) {
      spots.push({
        level: 'warn',
        sev: 1.5,
        t: m.stu!.t,
        text:
          m.ref.kind === 'tap'
            ? `${at(m)} (${footName(m.ref.foot)}): the teacher only taps here without weight; you put your weight on the foot.`
            : `${at(m)} (${footName(m.ref.foot)}): the teacher takes the weight here; you only tap.`,
      });
    }
  }
  spots.sort((a, b) => b.sev - a.sev);
  out.push(...spots.slice(0, 6).map(({ sev: _s, ...f }) => f));
  if (spots.length > 6) out.push({ level: 'info', text: `…and ${spots.length - 6} more spots, see the step timeline.` });

  if (c.overall >= 85 && spots.length === 0) {
    out.push({ level: 'good', text: 'Steps and foot placement match the reference well.' });
  }
  return out;
}

/** Rhythmus relativ zur Referenz. Ob die Schritte zur Musik passen, prüft timing.ts. */
function buildRhythm(c: ChoreoComparison): ChoreoFeedback[] {
  const out: ChoreoFeedback[] = [];
  const ok = c.matches.filter((m) => m.status === 'ok');
  // Systematisches Timing pro Fuß
  for (const foot of ['L', 'R'] as Foot[]) {
    const ds = ok.filter((m) => m.ref.foot === foot).map((m) => m.dt);
    if (ds.length < 3) continue;
    const mean = ds.reduce((a, b) => a + b, 0) / ds.length;
    const sameSign = ds.filter((d) => Math.sign(d) === Math.sign(mean) && Math.abs(d) > 0.05).length / ds.length;
    if (Math.abs(mean) > 0.08 && sameSign >= 0.6) {
      out.push({
        level: Math.abs(mean) > c.timingTol ? 'bad' : 'warn',
        text: `Your ${footName(foot)} is usually ${mean > 0 ? 'late' : 'early'} (about ${Math.abs(mean).toFixed(2)} s, ≈ ${fracBeat(
          Math.abs(mean),
          c.beatLen,
        )}).`,
      });
    }
  }
  const spots: (ChoreoFeedback & { sev: number })[] = [];
  for (const m of ok) {
    if (Math.abs(m.dtLocal) > c.timingTol * 0.7) {
      spots.push({
        level: Math.abs(m.dtLocal) > c.timingTol * 1.3 ? 'bad' : 'warn',
        sev: 1 + Math.abs(m.dtLocal) / c.timingTol,
        t: m.stu!.t,
        text: `${at(m)} (${footName(m.ref.foot)}): about ${Math.abs(m.dtLocal).toFixed(2)} s ${m.dtLocal > 0 ? 'late' : 'early'}.`,
      });
    }
  }
  spots.sort((a, b) => b.sev - a.sev);
  out.push(...spots.slice(0, 4).map(({ sev: _s, ...f }) => f));
  return out;
}

function fracBeat(sec: number, beatLen: number): string {
  const q = Math.round((sec / beatLen) * 4) / 4;
  if (q <= 0) return 'less than ¼ count';
  const names: Record<string, string> = { '0.25': '¼ count', '0.5': '½ count', '0.75': '¾ count', '1': '1 count' };
  return names[String(q)] ?? `${q.toFixed(2)} counts`;
}

function buildWarnings(ref: FootworkAnalysis, stu: FootworkAnalysis, c: ChoreoComparison): string[] {
  const w: string[] = [];
  for (const [a, name] of [
    [ref, 'reference'],
    [stu, 'your video'],
  ] as const) {
    if (a.clean.detectionRate < 0.85) {
      w.push(`In ${name}, the body was only detected in ${Math.round(a.clean.detectionRate * 100)}% of frames.`);
    }
  }
  if (c.countsAssumed) {
    w.push(
      `Counts are estimated: the first step of the reference is taken as count 1 (≈ ${Math.round(
        60 / c.beatLen,
      )} BPM). Set the beat of the reference for exact counts.`,
    );
  }
  w.push('Foot placement forward/back is estimated from the video height and is less precise than left/right.');
  return w;
}

function median(a: number[]): number {
  if (!a.length) return NaN;
  const v = [...a].sort((x, y) => x - y);
  return v[Math.floor(v.length / 2)];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
