import { formatTime, placementText, type ChoreoComparison, type FootworkAnalysis, type Step, type StepMatch } from '../analysis/footwork';
import { esc, focusHtml } from './focus';
import { ChoreoPlayer, FOOT_COLOR, STATUS_COLOR, matchGrade, stuTime } from './choreo-player';

/** Baut die Ergebnisansicht des Choreografie-Modus auf. Gibt eine Aufräumfunktion zurück. */
export function renderChoreoResults(
  el: HTMLElement,
  ref: FootworkAnalysis,
  stu: FootworkAnalysis,
  cmp: ChoreoComparison,
  stuUrl: string | null,
): () => void {
  const pct = (v: number) => `${Math.round(v)}%`;
  const grade = (v: number) => (v >= 80 ? 'good' : v >= 60 ? 'warn' : 'bad');
  const bpm = Math.round(60 / cmp.beatLen);
  const tempo = cmp.map.slopeAt((ref.range[0] + ref.range[1]) / 2);

  el.hidden = false;
  el.innerHTML = `
    <h2>Result</h2>
    <div class="scores">
      <div class="score ${grade(cmp.overall)}"><span>Overall</span><strong>${pct(cmp.overall)}</strong></div>
      <div class="score ${grade(cmp.stepsScore)}"><span>Steps</span><strong>${pct(cmp.stepsScore)}</strong></div>
      <div class="score ${grade(cmp.placement)}"><span>Foot placement</span><strong>${pct(cmp.placement)}</strong></div>
    </div>
    ${focusHtml(cmp.feedback)}
    ${cmp.warnings.length ? `<ul class="warnings">${cmp.warnings.map((w) => `<li>⚠️ ${esc(w)}</li>`).join('')}</ul>` : ''}

    <h3>Step timeline</h3>
    <div class="timeline-wrap"><canvas class="timeline" aria-label="Step timeline: teacher above, you below"></canvas></div>
    <p class="legend">
      ● step &nbsp; ◆ tap &nbsp; <span class="sw foot-l"></span> left &nbsp; <span class="sw foot-r"></span> right &nbsp;
      lines: <span class="dot good"></span> matches <span class="dot warn"></span> slightly off <span class="dot bad"></span> wrong &nbsp;
      ✕ missing &nbsp; ○ extra step. Tap the timeline to jump there.
    </p>

    <h3>Playback with overlay</h3>
    <div id="choreo-player" class="player"></div>

    <h3>All steps</h3>
    <div class="table-scroll">
      <table class="features steps">
        <thead><tr><th>Count</th><th>Foot</th><th>Teacher</th><th>You</th><th>Timing</th><th>Score</th></tr></thead>
        <tbody>${cmp.matches.map((m, i) => stepRow(m, i, cmp)).join('')}</tbody>
      </table>
    </div>

    <details class="more">
      <summary>Rhythm compared with the reference (not part of the score)</summary>
      <ul class="feedback">${
        cmp.rhythm.length
          ? cmp.rhythm.map((f) => `<li class="info">${esc(f.text)}${f.t !== undefined ? ` <button type="button" class="jump" data-t="${f.t}">▶ show</button>` : ''}</li>`).join('')
          : '<li class="info">Nothing stands out.</li>'
      }</ul>
      <p class="hint">Whether your steps fit the music is checked in the “Beat” tab.</p>
    </details>

    <details class="tech">
      <summary>Technical details</summary>
      <ul>
        <li>Reference: ${ref.steps.length} steps detected, beat ≈ ${bpm} BPM${cmp.countsAssumed ? ' (estimated from the steps)' : ' (set manually)'},
          body detected in ${Math.round(ref.clean.detectionRate * 100)}% of frames, left/right corrected ${ref.identityFixes}×</li>
        <li>Your video: ${stu.steps.length} steps detected, body detected in ${Math.round(stu.clean.detectionRate * 100)}% of frames,
          left/right corrected ${stu.identityFixes}×</li>
        <li>Your tempo is ${Math.round(100 / tempo)}% of the reference${
          Math.abs(tempo - 1) > 0.03 ? ' (compensated, timing is judged relative to your own tempo)' : ''
        }. Start offset and tempo are aligned automatically (Dynamic Time Warping).</li>
        <li>Step or tap is decided by the weight: if the same foot moves again right after, it was a tap.</li>
      </ul>
    </details>`;

  const canvas = el.querySelector<HTMLCanvasElement>('canvas.timeline')!;
  const timeline = new Timeline(canvas, ref, stu, cmp);
  const player = new ChoreoPlayer(el.querySelector('#choreo-player')!, ref, stu, cmp, stuUrl, (t) => timeline.draw(t));
  timeline.onSeek = (t) => player.seek(t, true);

  const jump = (t: number) => {
    player.seek(t - 0.15, true);
    el.querySelector('#choreo-player')!.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  el.querySelectorAll<HTMLButtonElement>('button.jump').forEach((b) => b.addEventListener('click', () => jump(Number(b.dataset.t))));
  el.querySelectorAll<HTMLTableRowElement>('tr[data-t]').forEach((r) => r.addEventListener('click', () => jump(Number(r.dataset.t))));

  const onResize = () => timeline.layout();
  window.addEventListener('resize', onResize);
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return () => {
    window.removeEventListener('resize', onResize);
    player.destroy();
  };
}

function stepRow(m: StepMatch, _i: number, cmp: ChoreoComparison): string {
  const desc = (s: Step) => `${s.kind === 'tap' ? 'tap' : 'step'} · ${placementText(s.placement)}`;
  const you =
    m.status === 'missing' ? '— missing' : m.status === 'wrong-foot' ? `other foot${m.stu ? ` (${desc(m.stu)})` : ''}` : desc(m.stu!);
  const timing =
    m.status === 'ok' && Math.abs(m.dtLocal) > 0.04 ? `${m.dtLocal > 0 ? '+' : '−'}${Math.abs(m.dtLocal).toFixed(2)} s` : m.status === 'ok' ? 'on time' : '';
  const g = matchGrade(m);
  const youCls = m.status !== 'ok' || !m.placementOk || !m.kindOk ? ' class="bad"' : '';
  const timCls = m.status === 'ok' && Math.abs(m.dtLocal) > cmp.timingTol * 0.7 ? ' class="warn"' : '';
  return `<tr data-t="${stuTime(m)}" title="${formatTime(stuTime(m))}">
    <td>${esc(m.count)}</td>
    <td><span class="sw ${m.ref.foot === 'L' ? 'foot-l' : 'foot-r'}"></span> ${m.ref.foot === 'L' ? 'left' : 'right'}</td>
    <td>${esc(desc(m.ref))}</td>
    <td${youCls}>${esc(you)}</td>
    <td${timCls}>${timing}</td>
    <td class="${g}">${Math.round(m.score * 100)}%</td>
  </tr>`;
}

/** Zeitleiste: oben die Schritte der Referenz (auf die Schülerzeit abgebildet), unten die eigenen. */
class Timeline {
  onSeek: (t: number) => void = () => {};
  private t0: number;
  private t1: number;
  private cssW = 0;
  private readonly cssH = 150;
  private readonly left = 64;
  private cursor = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    private ref: FootworkAnalysis,
    private stu: FootworkAnalysis,
    private cmp: ChoreoComparison,
  ) {
    const m = cmp.map;
    this.t0 = Math.max(0, Math.min(m.toStu(ref.range[0]), stu.range[0]) - 0.3);
    this.t1 = Math.min(stu.track.duration, Math.max(m.toStu(ref.range[1]), stu.range[1]) + 0.3);
    canvas.addEventListener('click', (e) => {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      if (x < this.left) return;
      this.onSeek(this.tOf(x));
    });
    this.layout();
  }

  layout(): void {
    const wrap = this.canvas.parentElement!;
    // Mindestens 70 px pro Sekunde, damit die Schritte nicht verschwimmen (dann horizontal scrollen)
    this.cssW = Math.max(wrap.clientWidth, this.left + (this.t1 - this.t0) * 70);
    const dpr = window.devicePixelRatio || 1;
    this.canvas.style.width = `${this.cssW}px`;
    this.canvas.style.height = `${this.cssH}px`;
    this.canvas.width = Math.round(this.cssW * dpr);
    this.canvas.height = Math.round(this.cssH * dpr);
    this.draw(this.cursor);
  }

  private xOf(t: number): number {
    return this.left + ((t - this.t0) / (this.t1 - this.t0)) * (this.cssW - this.left - 10);
  }
  private tOf(x: number): number {
    return this.t0 + ((x - this.left) / (this.cssW - this.left - 10)) * (this.t1 - this.t0);
  }

  draw(cursor: number): void {
    this.cursor = cursor;
    const ctx = this.canvas.getContext('2d')!;
    const dpr = this.canvas.width / this.cssW;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);
    const rows = { refL: 30, refR: 52, stuL: 104, stuR: 126 };
    const c = this.cmp;

    // Zählzeiten
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    const kStart = Math.floor((this.ref.range[0] - c.firstCount) / c.beatLen) - 1;
    const kEnd = Math.ceil((this.ref.range[1] - c.firstCount) / c.beatLen) + 1;
    for (let k = kStart; k <= kEnd; k++) {
      const x = this.xOf(c.map.toStu(c.firstCount + k * c.beatLen));
      if (x < this.left || x > this.cssW) continue;
      const n = (((k % 8) + 8) % 8) + 1;
      ctx.strokeStyle = n === 1 ? '#cfc4bb' : '#efe8e2';
      ctx.lineWidth = n === 1 ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(x, 14);
      ctx.lineTo(x, this.cssH - 6);
      ctx.stroke();
      ctx.fillStyle = n === 1 ? '#2b2420' : '#a39890';
      ctx.fillText(String(n), x, 10);
    }

    // Zeilenbeschriftung
    ctx.textAlign = 'left';
    ctx.fillStyle = '#7a7069';
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.fillText('Teacher', 6, 44);
    ctx.fillText('You', 6, 118);
    ctx.font = '10px system-ui, sans-serif';
    for (const [y, label] of [
      [rows.refL, 'L'],
      [rows.refR, 'R'],
      [rows.stuL, 'L'],
      [rows.stuR, 'R'],
    ] as const) {
      ctx.fillText(label, this.left - 14, y + 3);
    }

    // Verbindungen
    for (const m of c.matches) {
      const xr = this.xOf(c.map.toStu(m.ref.t));
      const yr = m.ref.foot === 'L' ? rows.refL : rows.refR;
      ctx.strokeStyle = STATUS_COLOR[matchGrade(m)];
      ctx.lineWidth = 2;
      if (m.stu) {
        const xs = this.xOf(m.stu.t);
        const ys = m.stu.foot === 'L' ? rows.stuL : rows.stuR;
        ctx.beginPath();
        ctx.moveTo(xr, yr + 6);
        ctx.lineTo(xs, ys - 6);
        ctx.stroke();
      } else {
        const xs = this.xOf(m.expected);
        const ys = m.ref.foot === 'L' ? rows.stuL : rows.stuR;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(xr, yr + 6);
        ctx.lineTo(xs, ys - 6);
        ctx.stroke();
        ctx.setLineDash([]);
        cross(ctx, xs, ys, 5);
      }
    }
    // Marker
    for (const m of c.matches) marker(ctx, this.xOf(c.map.toStu(m.ref.t)), m.ref.foot === 'L' ? rows.refL : rows.refR, m.ref);
    for (const s of this.stu.steps) {
      const x = this.xOf(s.t);
      if (x < this.left - 4) continue;
      const y = s.foot === 'L' ? rows.stuL : rows.stuR;
      if (c.extras.includes(s)) {
        ctx.strokeStyle = '#a39890';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.stroke();
      } else marker(ctx, x, y, s);
    }

    // Cursor
    const xc = this.xOf(cursor);
    if (xc >= this.left && xc <= this.cssW) {
      ctx.strokeStyle = '#d9480f';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(xc, 14);
      ctx.lineTo(xc, this.cssH - 4);
      ctx.stroke();
      const wrap = this.canvas.parentElement!;
      if (xc < wrap.scrollLeft + 40 || xc > wrap.scrollLeft + wrap.clientWidth - 40) {
        wrap.scrollLeft = Math.max(0, xc - wrap.clientWidth / 2);
      }
    }
  }
}

function marker(ctx: CanvasRenderingContext2D, x: number, y: number, s: Step): void {
  ctx.fillStyle = FOOT_COLOR[s.foot];
  ctx.beginPath();
  if (s.kind === 'tap') {
    ctx.moveTo(x, y - 6);
    ctx.lineTo(x + 6, y);
    ctx.lineTo(x, y + 6);
    ctx.lineTo(x - 6, y);
    ctx.closePath();
  } else ctx.arc(x, y, 5.5, 0, Math.PI * 2);
  ctx.fill();
}

function cross(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.strokeStyle = STATUS_COLOR.bad;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(x - r, y - r);
  ctx.lineTo(x + r, y + r);
  ctx.moveTo(x + r, y - r);
  ctx.lineTo(x - r, y + r);
  ctx.stroke();
}
