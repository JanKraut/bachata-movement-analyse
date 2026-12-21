/**
 * Schräg gestellte Kamera erkennen und herausrechnen (Front-/Rückenansicht).
 *
 * Schon 2° Schräglage verschieben Hüftneigung, Schulterlinie und Gewichtsverlagerung so
 * stark, dass ein richtig getanzter Grundschritt durchfällt. Maßstab ist der Boden: Stehen
 * die Füße nebeneinander, liegt die Linie zwischen ihnen waagrecht. Weil ein Fuß weiter
 * vorn dieselbe Schräge vortäuscht, muss die mittlere Hüft- oder Schulterlinie sie bestätigen.
 * Eine einseitig schwache Hüfte allein wird so nicht als Kamerafehler weggerechnet.
 */
import type { CleanTrack } from './signal';
import { LM } from './types';

/** Kleinere Schräglagen liegen im Messrauschen */
const MIN_ROLL = 0.5;
const MAX_ROLL = 12;
/** So nah müssen Körper- und Fußlinie beieinander liegen (Grad) */
const AGREE = 3;
/** Anteil der Bilder, in denen die Füße nebeneinander stehen müssen */
const MIN_SHARE = 0.15;

/** Schräglage in Grad, positiv = rechte Bildseite tiefer. 0, wenn nicht sicher erkennbar. */
export function cameraRoll(c: CleanTrack): number {
  const hips = mean(lineAngles(c, LM.L_HIP, LM.R_HIP, 0));
  const shoulders = mean(lineAngles(c, LM.L_SHOULDER, LM.R_SHOULDER, 0));
  const all = lineAngles(c, LM.L_ANKLE, LM.R_ANKLE, 0.25);
  const near = all.filter((a) => Math.abs(a - hips) <= AGREE || Math.abs(a - shoulders) <= AGREE);
  if (near.length < MIN_SHARE * all.length) return 0;
  const feet = mode(near);
  return Math.abs(feet) >= MIN_ROLL && Math.abs(feet) <= MAX_ROLL ? feet : 0;
}

/** Bildpunkte um den Ursprung zurückdrehen. Merkmale hängen nur von Differenzen ab. */
export function levelTrack(c: CleanTrack, rollDeg: number): CleanTrack {
  const r = (rollDeg * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  return {
    ...c,
    x: c.x.map((xs, k) => xs.map((x, i) => x * cos + c.y[k][i] * sin)),
    y: c.y.map((ys, k) => ys.map((y, i) => y * cos - c.x[k][i] * sin)),
  };
}

/** Neigung der Linie zwischen zwei Punkten (−90..90°), nur bei genügend Abstand im Bild. */
function lineAngles(c: CleanTrack, a: number, b: number, minDist: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < c.t.length; i++) {
    if (!c.valid[i]) continue;
    const dx = c.x[a][i] - c.x[b][i];
    const dy = c.y[a][i] - c.y[b][i];
    const torso = Math.hypot(
      (c.x[LM.L_SHOULDER][i] + c.x[LM.R_SHOULDER][i] - c.x[LM.L_HIP][i] - c.x[LM.R_HIP][i]) / 2,
      (c.y[LM.L_SHOULDER][i] + c.y[LM.R_SHOULDER][i] - c.y[LM.L_HIP][i] - c.y[LM.R_HIP][i]) / 2,
    );
    if (!dx || Math.abs(dx) < minDist * torso) continue;
    out.push((Math.atan(dy / dx) * 180) / Math.PI);
  }
  return out;
}

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);

/** Dichteste Stelle (wiederholt die engere Hälfte wählen): unempfindlich gegen gehobene und vorgesetzte Füße. */
function mode(values: number[]): number {
  let v = [...values].sort((a, b) => a - b);
  if (v.length < 30) return NaN;
  const stop = Math.max(10, v.length * 0.1);
  while (v.length > stop) {
    const half = Math.ceil(v.length / 2);
    let best = 0;
    for (let i = 0; i + half <= v.length; i++) if (v[i + half - 1] - v[i] < v[best + half - 1] - v[best]) best = i;
    v = v.slice(best, best + half);
  }
  return mean(v);
}
