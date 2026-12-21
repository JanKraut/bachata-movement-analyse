import { ON_BEAT, type TimingAnalysis } from '../analysis/timing';
import type { BeatInfo } from '../analysis/cycle';
import { esc, focusHtml } from './focus';

/** Ergebnis der Takt-Auswertung: nur der Rhythmus, keine Schritt- oder Hüftbewertung. */
export function renderBeatResults(
  el: HTMLElement,
  a: TimingAnalysis,
  beat: BeatInfo,
  source: string,
  url: string | null,
): () => void {
  const grade = a.score >= 80 ? 'good' : a.score >= 60 ? 'warn' : 'bad';
  const usual = Math.abs(a.mean) <= 0.03 ? 'on time' : `${Math.abs(a.mean).toFixed(2)} s ${a.mean > 0 ? 'late' : 'early'}`;
  el.hidden = false;
  el.innerHTML = `
    <h2>Your timing</h2>
    <div class="scores">
      <div class="score ${grade}"><span>On the beat</span><strong>${Math.round(a.score)}%</strong></div>
      <div class="score"><span>Steps on time</span><strong>${a.onBeat}/${a.steps.length}</strong></div>
      <div class="score"><span>Usually</span><strong class="small">${usual}</strong></div>
    </div>
    ${focusHtml(a.feedback)}

    <h3>Early or late, count by count</h3>
    ${chart(a)}
    <p class="legend"><span class="sw ontime"></span> on time &nbsp; ● one step &nbsp; ▬ your average on this count</p>

    ${
      url
        ? `<h3>Watch and listen</h3>
    <div class="beat-player"><video controls playsinline></video><b class="beat-count" aria-hidden="true"></b></div>
    <p class="hint">The number shows the count of the music. Your foot should land when it changes.</p>`
        : ''
    }
    <details class="tech"><summary>Technical details</summary><ul>
      <li>${esc(source)}</li>
      <li>Beat: ${beat.bpm} BPM, first “1” at ${beat.firstCountSec.toFixed(2)} s.</li>
      <li>Only the moment your foot lands counts. Missing steps, foot placement and hips are not judged here.</li>
      <li>Up to ${ON_BEAT.toFixed(2)} s counts as on time. Sound and picture of a phone video can be a few hundredths of a second apart.</li>
    </ul></details>`;

  const video = el.querySelector('video');
  let raf = 0;
  if (video && url) {
    video.src = url;
    video.currentTime = Math.max(0, beat.firstCountSec - 2);
    const badge = el.querySelector<HTMLElement>('.beat-count')!;
    const tick = () => {
      const b = (video.currentTime - beat.firstCountSec) / a.beatLen;
      badge.textContent = b < 0 ? '–' : String((Math.floor(b) % 8) + 1);
      badge.classList.toggle('hit', b >= 0 && b - Math.floor(b) < 0.25);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return () => {
    cancelAnimationFrame(raf);
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    el.innerHTML = '';
  };
}

/** Punkte je Zählzeit: oben zu früh, unten zu spät, grünes Band = im Takt. */
function chart(a: TimingAnalysis): string {
  const W = 360;
  const H = 210;
  const left = 40;
  const top = 12;
  const bottom = 26;
  const range = Math.min(0.5, Math.max(0.2, ...a.steps.map((s) => Math.abs(s.dt))));
  const mid = (top + H - bottom) / 2;
  const half = (H - top - bottom) / 2 - 6;
  const y = (dt: number) => mid + (Math.max(-range, Math.min(range, dt)) / range) * half;
  const w = (W - left - 6) / a.counts.length;
  const x = (count: string) => left + (a.counts.findIndex((c) => c.count === count) + 0.5) * w;
  return `<svg class="beat-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="How early or late you step on each count">
    <rect x="${left}" y="${y(-ON_BEAT)}" width="${W - left - 6}" height="${y(ON_BEAT) - y(-ON_BEAT)}" class="band"/>
    <line x1="${left}" x2="${W - 6}" y1="${mid}" y2="${mid}" class="zero"/>
    <text x="4" y="${top + 12}">early</text><text x="4" y="${H - bottom - 4}">late</text>
    ${a.steps.map((s, i) => `<circle cx="${(x(s.count) + ((i % 3) - 1) * Math.min(5, w / 8)).toFixed(1)}" cy="${y(s.dt).toFixed(1)}" r="3.5"/>`).join('')}
    ${a.counts
      .map(
        (c) => `<line x1="${(x(c.count) - w * 0.32).toFixed(1)}" x2="${(x(c.count) + w * 0.32).toFixed(1)}" y1="${y(c.mean).toFixed(1)}" y2="${y(c.mean).toFixed(1)}" class="avg"/>
    <text x="${x(c.count).toFixed(1)}" y="${H - 8}" text-anchor="middle" class="count">${esc(c.count)}</text>`,
      )
      .join('')}
  </svg>`;
}
