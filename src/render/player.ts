import type { Comparison, TrackAnalysis } from '../analysis/compare';
import { BINS } from '../analysis/cycle';
import { drawSkeleton, frameIndex, framePoints, ghostPoints, refPhaseAt } from './skeleton';

const MAX_CANVAS = 1280;

/**
 * Wiedergabe des Schülervideos mit eigenem Skelett und dem „Geist“ der Referenz.
 * Ohne Video (Demo) läuft eine interne Uhr vor dunklem Hintergrund.
 */
export class OverlayPlayer {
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
  private lastPhaseEmit = 0;

  constructor(
    private root: HTMLElement,
    private ref: TrackAnalysis,
    private stu: TrackAnalysis,
    private cmp: Comparison,
    videoUrl: string | null,
    private onPhase: (refPhase: number) => void,
  ) {
    const { width, height } = stu.track;
    this.k = Math.min(1, MAX_CANVAS / Math.max(width, height));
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
            <option value="0.5">0.5×</option>
            <option value="1" selected>1×</option>
          </select>
        </label>
        <label class="check"><input type="checkbox" class="self" checked> Me</label>
        <label class="check"><input type="checkbox" class="ghost" checked> Reference</label>
        <button type="button" class="worst">Jump to weakest spot</button>
      </div>
      <p class="legend">
        <span class="sw self"></span> Your skeleton (hip line shows the ${cmp.features[0].def.short}: <span class="dot good"></span> matches
        <span class="dot warn"></span> slightly off <span class="dot bad"></span> clearly off)
        &nbsp; <span class="sw ghost"></span> reference in the same cycle phase, aligned to your feet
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
      this.video.loop = true;
      this.video.addEventListener('play', () => this.updatePlayLabel());
      this.video.addEventListener('pause', () => this.updatePlayLabel());
    }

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
    root.querySelector('.worst')!.addEventListener('click', () => this.jumpToWorst());

    this.seek(stu.clean.t[stu.profile.i0] ?? 0);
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

  private get time(): number {
    return this.video ? this.video.currentTime : this.clock.t;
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

  private seek(t: number): void {
    if (this.video) this.video.currentTime = t;
    else this.clock.t = t;
  }

  /** Springt in die Mitte des aktiven Bereichs an die Phase mit der schlechtesten Bewertung. */
  private jumpToWorst(): void {
    const tilt = this.cmp.features[0].binScore;
    const shift = this.cmp.features[1].binScore;
    let worst = 0;
    for (let b = 1; b < BINS; b++) if (tilt[b] + shift[b] < tilt[worst] + shift[worst]) worst = b;
    const p = this.stu.profile;
    const stuPhase = ((worst + this.cmp.shift) % BINS) / BINS;
    const tMid = (this.stu.clean.t[p.i0] + this.stu.clean.t[p.i1]) / 2;
    const t = p.t0 + (Math.floor((tMid - p.t0) / p.period) + stuPhase) * p.period;
    if (this.video) this.video.pause();
    this.clock.playing = false;
    this.updatePlayLabel();
    this.seek(Math.max(0, Math.min(this.stu.track.duration, t)));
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
  }

  private draw(t: number): void {
    const { ctx, k } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.video) {
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    } else {
      ctx.fillStyle = '#25201c';
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }
    ctx.setTransform(k, 0, 0, k, 0, 0);
    const lw = Math.max(3, Math.min(this.stu.track.width, this.stu.track.height) / 160);

    const refPhase = refPhaseAt(this.stu, this.cmp, t);
    const bin = Math.floor(refPhase * BINS) % BINS;
    const tilt = this.cmp.features[0];
    const hipScore = tilt.binScore[bin];
    const hipColor = hipScore >= 0.8 ? '#2f9e44' : hipScore >= 0.5 ? '#f59f00' : '#e03131';
    const inActive = t >= this.stu.clean.t[this.stu.profile.i0] && t <= this.stu.clean.t[this.stu.profile.i1];

    if (this.showGhost && inActive) {
      const g = ghostPoints(this.ref, this.stu, this.cmp, t);
      if (g) drawSkeleton(ctx, g, { color: '#4dabf7', width: lw * 1.2, alpha: 0.75 });
    }
    if (this.showSelf) {
      const pts = framePoints(this.stu, frameIndex(this.stu, t));
      drawSkeleton(ctx, pts, {
        color: '#ffffff',
        outline: 'rgba(0,0,0,0.55)',
        width: lw,
        hipColor: inActive ? hipColor : undefined,
        joints: true,
      });
    }

    const side = this.cmp.sides ? ` · ${this.cmp.leftMask[bin] ? 'left' : 'right'} side` : '';
    const count = this.ref.profile.fromBeat ? `Count ${Math.floor(refPhase * 8) + 1}` : `Phase ${Math.round(refPhase * 100)}%`;
    this.hud.textContent = inActive
      ? `${count}${side} · ${tilt.def.short} ${Math.round(hipScore * 100)}%`
      : 'Outside the dance phase';

    const now = performance.now();
    if (now - this.lastPhaseEmit > 80) {
      this.lastPhaseEmit = now;
      this.onPhase(refPhase);
    }
  }
}
