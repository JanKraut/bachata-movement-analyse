import { BINS } from '../analysis/cycle';

export interface CycleChartData {
  refMean: Float64Array;
  refStd: Float64Array;
  stu: Float64Array;
  binScore: Float64Array;
  leftMask: Uint8Array;
  scale: number;
  unit: string;
  /** true = Achse in Zählzeiten 1–8, sonst Phase in % */
  counts: boolean;
  /** false = keine Einfärbung nach linker/rechter Seite (Seitenansicht) */
  sides?: boolean;
}

const C = {
  grid: '#e7e1dc',
  axis: '#8a817a',
  band: 'rgba(60, 52, 46, 0.13)',
  ref: '#3c342e',
  stu: '#d9480f',
  left: 'rgba(25, 113, 194, 0.06)',
  right: 'rgba(240, 140, 0, 0.07)',
  cursor: '#1971c2',
  bad: '#e03131',
  warn: '#f59f00',
};

/** Zeichnet Referenz (Linie + Toleranzband) und Schüler-Kurve über einen 8er-Zyklus. */
export function drawCycleChart(canvas: HTMLCanvasElement, d: CycleChartData, cursor?: number): void {
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 360;
  const cssH = canvas.clientHeight || 180;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const pad = { l: 40, r: 10, t: 20, b: 24 };
  const w = cssW - pad.l - pad.r;
  const h = cssH - pad.t - pad.b;
  const s = d.scale;

  let lo = Infinity;
  let hi = -Infinity;
  for (let b = 0; b < BINS; b++) {
    lo = Math.min(lo, (d.refMean[b] - d.refStd[b]) * s, d.stu[b] * s);
    hi = Math.max(hi, (d.refMean[b] + d.refStd[b]) * s, d.stu[b] * s);
  }
  const span = Math.max(hi - lo, 1e-6);
  lo -= span * 0.1;
  hi += span * 0.1;
  const X = (b: number) => pad.l + (b / BINS) * w;
  const Y = (v: number) => pad.t + h - ((v * s - lo) / (hi - lo)) * h;

  // Seitenbereiche
  if (d.sides !== false) {
    for (let b = 0; b < BINS; b++) {
      ctx.fillStyle = d.leftMask[b] ? C.left : C.right;
      ctx.fillRect(X(b), pad.t, w / BINS + 0.5, h);
    }
  }
  // Problemstellen markieren
  for (let b = 0; b < BINS; b++) {
    if (d.binScore[b] >= 0.5) continue;
    ctx.fillStyle = d.binScore[b] < 0.2 ? C.bad : C.warn;
    ctx.globalAlpha = 0.85;
    ctx.fillRect(X(b), pad.t + h + 1, w / BINS + 0.5, 4);
    ctx.globalAlpha = 1;
  }

  // Raster und Achsen
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillStyle = C.axis;
  ctx.strokeStyle = C.grid;
  ctx.lineWidth = 1;
  for (const v of niceTicks(lo, hi, 4)) {
    const y = pad.t + h - ((v - lo) / (hi - lo)) * h;
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(pad.l + w, y);
    ctx.stroke();
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(formatTick(v), pad.l - 6, y);
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  if (d.counts) {
    for (let k = 0; k < 8; k++) {
      const x = pad.l + ((k + 0.5) / 8) * w;
      ctx.fillText(String(k + 1), x, pad.t + h + 7);
      if (k > 0) {
        ctx.beginPath();
        ctx.moveTo(pad.l + (k / 8) * w, pad.t);
        ctx.lineTo(pad.l + (k / 8) * w, pad.t + h);
        ctx.stroke();
      }
    }
  } else {
    for (const p of [0, 25, 50, 75, 100]) ctx.fillText(`${p}%`, pad.l + (p / 100) * w, pad.t + h + 7);
  }
  ctx.textAlign = 'left';
  ctx.fillText(d.unit, 4, 4);
  // Seiten-Beschriftung je zusammenhängendem Abschnitt
  ctx.textAlign = 'center';
  let start = 0;
  for (let b = 1; b <= BINS && d.sides !== false; b++) {
    if (b < BINS && d.leftMask[b] === d.leftMask[start]) continue;
    if (b - start >= 6) ctx.fillText(d.leftMask[start] ? 'Left side' : 'Right side', X((start + b) / 2), 4);
    start = b;
  }

  // Toleranzband der Referenz
  ctx.fillStyle = C.band;
  ctx.beginPath();
  for (let b = 0; b <= BINS; b++) ctx.lineTo(X(b), Y(d.refMean[b % BINS] + d.refStd[b % BINS]));
  for (let b = BINS; b >= 0; b--) ctx.lineTo(X(b), Y(d.refMean[b % BINS] - d.refStd[b % BINS]));
  ctx.closePath();
  ctx.fill();

  line(ctx, d.refMean, X, Y, C.ref, 2, [5, 4]);
  line(ctx, d.stu, X, Y, C.stu, 2.5);

  if (cursor !== undefined) {
    ctx.strokeStyle = C.cursor;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(pad.l + cursor * w, pad.t);
    ctx.lineTo(pad.l + cursor * w, pad.t + h);
    ctx.stroke();
  }
}

function line(
  ctx: CanvasRenderingContext2D,
  a: Float64Array,
  X: (b: number) => number,
  Y: (v: number) => number,
  color: string,
  width: number,
  dash: number[] = [],
) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let b = 0; b <= BINS; b++) ctx.lineTo(X(b), Y(a[b % BINS]));
  ctx.stroke();
  ctx.setLineDash([]);
}

function niceTicks(lo: number, hi: number, n: number): number[] {
  const raw = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(Math.abs(v) < step / 1e6 ? 0 : v);
  return out;
}

function formatTick(v: number): string {
  const abs = Math.abs(v);
  return (abs >= 10 || abs === 0 ? v.toFixed(0) : v.toFixed(1));
}
