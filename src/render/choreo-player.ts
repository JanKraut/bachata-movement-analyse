import { countLabel, placementText, type ChoreoComparison, type Foot, type FootworkAnalysis, type StepMatch } from '../analysis/footwork';
import { LANDMARK_COUNT, LM } from '../analysis/types';
import { drawSkeleton, type Pt } from './skeleton';

const MAX_CANVAS = 1280;
export const FOOT_COLOR: Record<Foot, string> = { L: '#f59f00', R: '#7048e8' };
export const STATUS_COLOR = { good: '#2f9e44', warn: '#f59f00', bad: '#e03131' };

export function matchGrade(m: StepMatch): keyof typeof STATUS_COLOR {
  if (m.status !== 'ok') return 'bad';
  return m.score >= 0.8 ? 'good' : m.score >= 0.55 ? 'warn' : 'bad';
}

/** Zeit des Schritts im Schülervideo (bei fehlendem Schritt: wann er erwartet wurde) */
export const stuTime = (m: StepMatch) => m.stu?.t ?? m.expected;

function points(a: FootworkAnalysis, i: number): Pt[] {
  const out: Pt[] = [];
  for (let k = 0; k < LANDMARK_COUNT; k++) {
    const x = a.clean.x[k][i];
    const y = a.clean.y[k][i];
    out.push(Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null);
  }
  return out;
}

function frameAt(a: FootworkAnalysis, t: number): number {
  return Math.max(0, Math.min(a.clean.t.length - 1, Math.round(t * a.track.fps)));
}

function footPt(p: Pt[], side: Foot): Pt {
  const ks = side === 'L' ? [LM.L_ANKLE, LM.L_HEEL, LM.L_FOOT] : [LM.R_ANKLE, LM.R_HEEL, LM.R_FOOT];
  const v = ks.map((k) => p[k]).filter((q): q is [number, number] => !!q);
  if (!v.length) return null;
  return [v.reduce((s, q) => s + q[0], 0) / v.length, v.reduce((s, q) => s + q[1], 0) / v.length];
}

/**
 * Schülervideo mit eigenem Skelett, farbigen Füßen und dem „Geist“ der Referenz
 * zur zeitlich passenden Stelle (über die DTW-Abbildung), auf die Füße ausgerichtet.
 */
export class ChoreoPlayer {
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private k: number;
  private raf = 0;
  private clock = { t: 0, playing: false, last: 0 };
  private rate = 1;
  private showSelf = true;
  private showGhost = true;
  private slider: HTMLInputElement;
  private playBtn: HTMLButtonElement;
  private hud: HTMLElement;
  private issues: number[];
  private scale: number;
  private lastEmit = 0;

  constructor(
    private root: HTMLElement,
    private ref: FootworkAnalysis,
    private stu: FootworkAnalysis,
    private cmp: ChoreoComparison,
    videoUrl: string | null,
    private onTime: (t: number) => void,
  ) {
    const { width, height } = stu.track;
    this.k = Math.min(1, MAX_CANVAS / Math.max(width, height));
    // Geist auf die Körpergröße des Schülers skalieren (über die Beinlänge)
    this.scale = stu.unit / ref.unit;
    this.issues = cmp.matches
      .filter((m) => matchGrade(m) !== 'good')
      .map(stuTime)
      .sort((a, b) => a - b);
    root.innerHTML = `
      <div class="stage" style="aspect-ratio:${width}/${height};width:min(100%, calc(70vh * ${(width / height).toFixed(4)}))">
        ${videoUrl ? '<video playsinline muted></video>' : ''}
        <canvas></canvas>
        <div class="hud"></div>
      </div>
      <div class="player-controls">
        <button type="button" class="play">▶ Play</button>
        <input type="range" class="seek" min="0" max="${stu.track.duration}" step="0.01" value="0" aria-label="Position">
        <label>Speed
          <select class="speed">
            <option value="0.25">0.25×</option>
            <option value="0.5" selected>0.5×</option>
            <option value="1">1×</option>
          </select>
        </label>
        <label class="check"><input type="checkbox" class="self" checked> Me</label>
        <label class="check"><input type="checkbox" class="ghost" checked> Reference</label>
        <button type="button" class="prev" ${this.issues.length ? '' : 'disabled'}>◀ Previous spot</button>
        <button type="button" class="next" ${this.issues.length ? '' : 'disabled'}>Next spot ▶</button>
      </div>
      <p class="legend">
        <span class="sw foot-l"></span> left foot &nbsp; <span class="sw foot-r"></span> right foot &nbsp;
        <span class="sw ghost"></span> reference at the same moment, aligned to your feet &nbsp;
        rings: <span class="dot good"></span> step matches <span class="dot warn"></span> slightly off <span class="dot bad"></span> wrong or missing
      </p>`;
    this.canvas = root.querySelector('canvas')!;
    this.canvas.width = Math.round(width * this.k);
    this.canvas.height = Math.round(height * this.k);
    this.ctx = this.canvas.getContext('2d')!;
    this.slider = root.querySelector('.seek')!;
    this.playBtn = root.querySelector('.play')!;
    this.hud = root.querySelector('.hud')!;

    if (videoUrl) {
      this.video = root.querySelector('video')!;
      this.video.src = videoUrl;
      this.video.playbackRate = 0.5;
      this.video.addEventListener('play', () => this.updatePlayLabel());
      this.video.addEventListener('pause', () => this.updatePlayLabel());
    }
    this.rate = 0.5;

    this.playBtn.addEventListener('click', () => this.toggle());
    this.slider.addEventListener('input', () => this.seek(Number(this.slider.value)));
    root.querySelector<HTMLSelectElement>('.speed')!.addEventListener('change', (e) => {
      this.rate = Number((e.target as HTMLSelectElement).value);
      if (this.video) this.video.playbackRate = this.rate;
    });
    root.querySelector<HTMLInputElement>('.self')!.addEventListener('change', (e) => {
      this.showSelf = (e.target as HTMLInputElement).checked;
    });
    root.querySelector<HTMLInputElement>('.ghost')!.addEventListener('change', (e) => {
      this.showGhost = (e.target as HTMLInputElement).checked;
    });
    root.querySelector('.prev')!.addEventListener('click', () => this.jumpIssue(-1));
    root.querySelector('.next')!.addEventListener('click', () => this.jumpIssue(1));

    this.seek(Math.max(0, cmp.map.toStu(ref.range[0])));
    const loop = () => {
      this.tick();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
    }
    this.root.innerHTML = '';
  }

  get time(): number {
    return this.video ? this.video.currentTime : this.clock.t;
  }

  /** Springt zu t (s im Schülervideo) und hält an, kurz vor dem Schritt */
  seek(t: number, pause = false): void {
    const tt = Math.max(0, Math.min(this.stu.track.duration, t));
    if (pause) {
      this.video?.pause();
      this.clock.playing = false;
      this.updatePlayLabel();
    }
    if (this.video) this.video.currentTime = tt;
    else this.clock.t = tt;
  }

  private toggle(): void {
    if (this.video) {
      if (this.video.paused) void this.video.play();
      else this.video.pause();
    } else {
      this.clock.playing = !this.clock.playing;
      this.clock.last = performance.now();
      this.updatePlayLabel();
    }
  }

  private updatePlayLabel(): void {
    const playing = this.video ? !this.video.paused : this.clock.playing;
    this.playBtn.textContent = playing ? '❚❚ Pause' : '▶ Play';
  }

  private jumpIssue(dir: 1 | -1): void {
    const now = this.time + (dir > 0 ? 0.35 : -0.05);
    const lead = 0.15; // kurz vor dem Schritt anhalten
    const list = this.issues;
    const target = dir > 0 ? list.find((t) => t - lead > now - 0.01) : [...list].reverse().find((t) => t - lead < now - 0.4);
    if (target !== undefined) this.seek(target - lead, true);
  }

  private tick(): void {
    if (!this.video && this.clock.playing) {
      const now = performance.now();
      this.clock.t += ((now - this.clock.last) / 1000) * this.rate;
      this.clock.last = now;
      if (this.clock.t >= this.stu.track.duration) this.clock.t = 0;
    }
    const t = this.time;
    if (document.activeElement !== this.slider) this.slider.value = String(t);
    this.draw(t);
    const now = performance.now();
    if (now - this.lastEmit > 60) {
      this.lastEmit = now;
      this.onTime(t);
    }
  }

  private ghost(t: number): Pt[] | null {
    const i = frameAt(this.stu, t);
    const own = points(this.stu, i);
    const fl = footPt(own, 'L');
    const fr = footPt(own, 'R');
    if (!fl || !fr) return null;
    const j = frameAt(this.ref, this.cmp.map.toRef(t));
    const rp = points(this.ref, j);
    const gl = footPt(rp, 'L');
    const gr = footPt(rp, 'R');
    if (!gl || !gr) return null;
    const ax = (fl[0] + fr[0]) / 2;
    const ay = Math.max(fl[1], fr[1]);
    const rx = (gl[0] + gr[0]) / 2;
    const ry = Math.max(gl[1], gr[1]);
    const mirror = this.ref.sx !== this.stu.sx ? -1 : 1;
    const s = this.scale;
    return rp.map((p) => (p ? [ax + mirror * (p[0] - rx) * s, ay + (p[1] - ry) * s] : null));
  }

  private draw(t: number): void {
    const { ctx, k } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.video) ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    else {
      ctx.fillStyle = '#25201c';
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }
    ctx.setTransform(k, 0, 0, k, 0, 0);
    const lw = Math.max(3, Math.min(this.stu.track.width, this.stu.track.height) / 160);
    const [s0, s1] = [this.cmp.map.toStu(this.ref.range[0]), this.cmp.map.toStu(this.ref.range[1])];
    const active = t >= s0 - 0.3 && t <= s1 + 0.3;

    let ghost: Pt[] | null = null;
    if (this.showGhost && active) {
      ghost = this.ghost(t);
      if (ghost) {
        drawSkeleton(ctx, ghost, { color: '#4dabf7', width: lw * 1.1, alpha: 0.7 });
        this.drawFeet(ghost, lw * 1.1, 0.7);
      }
    }
    const own = points(this.stu, frameAt(this.stu, t));
    if (this.showSelf) {
      drawSkeleton(ctx, own, { color: '#ffffff', outline: 'rgba(0,0,0,0.55)', width: lw, joints: true });
      this.drawFeet(own, lw * 1.4, 1);
    }

    // Ringe um gerade gesetzte Schritte (bzw. dort, wo ein fehlender Schritt erwartet wurde)
    for (const m of this.cmp.matches) {
      const ts = stuTime(m);
      const age = t - ts;
      if (age < -0.05 || age > 0.6) continue;
      const foot = m.stu?.foot ?? m.ref.foot;
      const src = m.stu ? own : ghost ?? own;
      const p = footPt(src, foot);
      if (!p) continue;
      const alpha = 1 - Math.max(0, age) / 0.6;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = STATUS_COLOR[matchGrade(m)];
      ctx.lineWidth = lw * 1.2;
      ctx.beginPath();
      ctx.arc(p[0], p[1], lw * (6 + 6 * Math.max(0, age)), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    this.hud.textContent = active ? this.hudText(t) : 'Outside the choreography';
  }

  private drawFeet(p: Pt[], width: number, alpha: number): void {
    const { ctx } = this;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';
    ctx.lineWidth = width;
    for (const side of ['L', 'R'] as Foot[]) {
      const [a, h, f] = side === 'L' ? [LM.L_ANKLE, LM.L_HEEL, LM.L_FOOT] : [LM.R_ANKLE, LM.R_HEEL, LM.R_FOOT];
      const pa = p[a];
      const ph = p[h];
      const pf = p[f];
      if (!pa || !ph || !pf) continue;
      ctx.strokeStyle = FOOT_COLOR[side];
      ctx.beginPath();
      ctx.moveTo(pa[0], pa[1]);
      ctx.lineTo(ph[0], ph[1]);
      ctx.lineTo(pf[0], pf[1]);
      ctx.lineTo(pa[0], pa[1]);
      ctx.stroke();
    }
    ctx.restore();
  }

  private hudText(t: number): string {
    const c = this.cmp;
    let best: StepMatch | null = null;
    for (const m of c.matches) {
      const d = t - stuTime(m);
      if (d >= -0.35 && d <= 0.35 && (!best || Math.abs(d) < Math.abs(t - stuTime(best)))) best = m;
    }
    const count = countLabel(c.map.toRef(t), c.firstCount, c.beatLen);
    if (!best) return `Count ${count}`;
    const foot = best.ref.foot === 'L' ? 'left' : 'right';
    const teacher = `${best.ref.kind === 'tap' ? 'tap' : 'step'}, ${placementText(best.ref.placement)}`;
    let you: string;
    if (best.status === 'missing') you = 'no step';
    else if (best.status === 'wrong-foot') you = 'other foot';
    else {
      const parts = [`${best.stu!.kind === 'tap' ? 'tap' : 'step'}, ${placementText(best.stu!.placement)}`];
      if (Math.abs(best.dtLocal) > c.timingTol * 0.7) parts.push(`${Math.abs(best.dtLocal).toFixed(2)} s ${best.dtLocal > 0 ? 'late' : 'early'}`);
      you = parts.join(' · ');
    }
    const mark = matchGrade(best) === 'good' ? '✓' : matchGrade(best) === 'warn' ? '~' : '✗';
    return `Count ${best.count} · ${foot} foot · teacher: ${teacher} · you: ${you} ${mark}`;
  }
}
