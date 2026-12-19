import './style.css';
import { analyzeTrack, compare, type Comparison, type FeatureResult, type TrackAnalysis } from './analysis/compare';
import type { BeatInfo } from './analysis/cycle';
import { synthTrack } from './analysis/synthetic';
import type { PoseTrack, View } from './analysis/types';
import { activeDelegate, extractPoses, type ModelVariant } from './pose/landmarker';
import { heavyVideoWarning, readVideoInfo } from './pose/videoinfo';
import { drawCycleChart } from './render/chart';
import { OverlayPlayer } from './render/player';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const QUALITY: Record<string, { fps: number; variant: ModelVariant }> = {
  fast: { fps: 15, variant: 'lite' },
  standard: { fps: 30, variant: 'lite' },
  precise: { fps: 30, variant: 'full' },
};

interface Slot {
  file: File | null;
  url: string | null;
  cache: { key: string; track: PoseTrack } | null;
}
const slots: Record<'ref' | 'stu', Slot> = {
  ref: { file: null, url: null, cache: null },
  stu: { file: null, url: null, cache: null },
};

let player: OverlayPlayer | null = null;
let abort: AbortController | null = null;

for (const which of ['ref', 'stu'] as const) {
  $<HTMLInputElement>(`${which}-file`).addEventListener('change', (e) => {
    const file = (e.target as HTMLInputElement).files?.[0] ?? null;
    const slot = slots[which];
    if (slot.url) URL.revokeObjectURL(slot.url);
    slot.file = file;
    slot.url = file ? URL.createObjectURL(file) : null;
    slot.cache = null;
    const preview = $<HTMLVideoElement>(`${which}-preview`);
    preview.hidden = !file;
    if (slot.url) preview.src = slot.url;
    const label = (e.target as HTMLElement).nextElementSibling as HTMLElement;
    label.textContent = file ? file.name : 'Choose video …';
    const warn = $(`${which}-warn`);
    warn.hidden = true;
    if (file) {
      void readVideoInfo(file).then((info) => {
        if (slot.file !== file) return;
        const text = info && heavyVideoWarning(info);
        warn.textContent = text ? `⚠️ ${text}` : '';
        warn.hidden = !text;
      });
    }
    updateButtons();
  });
}

function updateButtons(): void {
  $<HTMLButtonElement>('analyze').disabled = !(slots.ref.file && slots.stu.file) || !!abort;
}

function setStatus(text: string, kind: 'info' | 'error' = 'info'): void {
  const el = $('status');
  el.textContent = text;
  el.className = `status ${kind}`;
}

function readBeat(): BeatInfo | undefined {
  const bpm = Number($<HTMLInputElement>('ref-bpm').value);
  if (!(bpm >= 40 && bpm <= 240)) return undefined;
  return { bpm, firstCountSec: Number($<HTMLInputElement>('ref-first').value) || 0 };
}

async function getTrack(which: 'ref' | 'stu', label: string, signal: AbortSignal): Promise<PoseTrack> {
  const slot = slots[which];
  const view = $<HTMLSelectElement>(`${which}-view`).value as View;
  const q = QUALITY[$<HTMLSelectElement>('quality').value];
  const key = `${q.fps}|${q.variant}`;
  if (slot.cache?.key === key) return { ...slot.cache.track, view };

  const progress = $<HTMLProgressElement>('progress');
  progress.hidden = false;
  progress.value = 0;
  setStatus(`${label}: loading model …`);
  let playback = false;
  const track = await extractPoses(slot.url!, view, {
    ...q,
    signal,
    onPause: (paused) => {
      if (paused) setStatus(`${label}: paused – keep this page open and the screen on to continue.`);
    },
    onPlaybackMode: () => {
      playback = true;
    },
    onProgress: (f) => {
      progress.value = f;
      const mode = playback ? ' (playback mode – the video plays through once, keep the screen on)' : '';
      setStatus(`${label}: detecting movement … ${Math.round(f * 100)}%${mode}`);
    },
  });
  slot.cache = { key, track };
  return track;
}

/**
 * Phones have only a few hardware video decoders. The two previews (and the
 * result player) each hold one, so we release them while frames are extracted.
 */
function releasePreviews(): () => void {
  player?.destroy();
  player = null;
  $('results').hidden = true;
  const restore: (() => void)[] = [];
  for (const which of ['ref', 'stu'] as const) {
    const preview = $<HTMLVideoElement>(`${which}-preview`);
    if (!preview.getAttribute('src')) continue;
    preview.pause();
    preview.removeAttribute('src');
    preview.load();
    restore.push(() => {
      if (slots[which].url) preview.src = slots[which].url!;
    });
  }
  return () => restore.forEach((r) => r());
}

/** Keeps the screen on during the analysis (otherwise phones lock and pause the page). */
async function keepScreenOn(): Promise<() => void> {
  const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } };
  if (!nav.wakeLock) return () => {};
  let lock: { release(): Promise<void> } | null = null;
  let active = true;
  const acquire = async () => {
    try {
      lock = await nav.wakeLock!.request('screen');
    } catch {
      /* not allowed (e.g. battery saver) – analysis still works while the page stays visible */
    }
  };
  const onVisible = () => {
    if (active && !document.hidden) void acquire();
  };
  document.addEventListener('visibilitychange', onVisible);
  await acquire();
  return () => {
    active = false;
    document.removeEventListener('visibilitychange', onVisible);
    void lock?.release().catch(() => {});
  };
}

$('analyze').addEventListener('click', async () => {
  abort = new AbortController();
  updateButtons();
  $('cancel').hidden = false;
  const restorePreviews = releasePreviews();
  const releaseWakeLock = await keepScreenOn();
  const started = performance.now();
  let stage = 'Reference';
  try {
    const refTrack = await getTrack('ref', 'Reference', abort.signal);
    stage = 'Your video';
    const stuTrack = await getTrack('stu', 'Your video', abort.signal);
    setStatus('Comparing …');
    stage = 'Reference';
    const ref = analyzeTrack(refTrack, readBeat());
    stage = 'Your video';
    const stu = analyzeTrack(stuTrack);
    const cmp = compare(ref, stu);
    const secs = ((performance.now() - started) / 1000).toFixed(0);
    setStatus(`Done in ${secs} s · processed locally (${activeDelegate ?? '–'})`);
    showResults(ref, stu, cmp, slots.stu.url);
  } catch (err) {
    if ((err as Error).name === 'AbortError') setStatus('Cancelled.');
    else {
      console.error(err);
      setStatus(`${stage}: ${(err as Error).message}`, 'error');
    }
  } finally {
    releaseWakeLock();
    restorePreviews();
    abort = null;
    $('cancel').hidden = true;
    $<HTMLProgressElement>('progress').hidden = true;
    updateButtons();
  }
});

$('cancel').addEventListener('click', () => abort?.abort());

$('demo').addEventListener('click', () => {
  // Teacher: clean, symmetric movement. Student: weak left side, upper body tilts along.
  const ref = analyzeTrack(synthTrack({ seed: 1, period: 4, duration: 24 }), { bpm: 120, firstCountSec: 0 });
  const stu = analyzeTrack(
    synthTrack({ seed: 2, period: 4.3, phaseSec: 1.1, hipTiltL: 3, shiftL: 0.09, shoulderFollow: 0.6, duration: 22 }),
  );
  setStatus('Demo: synthetic movement data (clean teacher, student with a weak left side).');
  showResults(ref, stu, compare(ref, stu), null);
});

function showResults(ref: TrackAnalysis, stu: TrackAnalysis, cmp: Comparison, stuUrl: string | null): void {
  player?.destroy();
  const el = $('results');
  el.hidden = false;
  const pct = (v: number) => `${Math.round(v)}%`;
  const grade = (v: number) => (v >= 80 ? 'good' : v >= 60 ? 'warn' : 'bad');
  const bpm = (a: TrackAnalysis) => Math.round((8 * 60) / a.profile.period);

  el.innerHTML = `
    <h2>Result</h2>
    <div class="scores">
      <div class="score ${grade(cmp.overall)}"><span>Overall</span><strong>${pct(cmp.overall)}</strong></div>
      <div class="score ${grade(cmp.left)}"><span>Left side</span><strong>${pct(cmp.left)}</strong></div>
      <div class="score ${grade(cmp.right)}"><span>Right side</span><strong>${pct(cmp.right)}</strong></div>
    </div>
    ${cmp.warnings.length ? `<ul class="warnings">${cmp.warnings.map((w) => `<li>⚠️ ${esc(w)}</li>`).join('')}</ul>` : ''}
    <ul class="feedback">${cmp.feedback.map((f) => `<li class="${f.level}">${esc(f.text)}</li>`).join('')}</ul>

    <h3>Playback with overlay</h3>
    <div id="player" class="player"></div>

    <h3>Features in detail</h3>
    <table class="features">
      <thead><tr><th>Feature</th><th>Overall</th><th>Left</th><th>Right</th></tr></thead>
      <tbody>${cmp.features.map((f) => row(f)).join('')}</tbody>
    </table>
    <p class="hint">“Left/Right” = the phase in which the hip is over the left or right leg (from the dancer’s point of view).</p>

    <div class="charts">${cmp.features
      .map(
        (f, i) => `<figure><figcaption>${esc(f.def.label)} <small>${pct(f.score)}</small></figcaption><canvas data-i="${i}"></canvas></figure>`,
      )
      .join('')}</div>
    <p class="legend chart-legend">
      <span class="sw ref"></span> reference (average of all repetitions) &nbsp;
      <span class="sw band"></span> natural spread of the reference &nbsp;
      <span class="sw stu"></span> you &nbsp;
      <span class="sw marks"></span> deviations
    </p>

    <details class="tech">
      <summary>Technical details</summary>
      <ul>
        <li>Reference: cycle ${fmt(ref.profile.period)} s (≈ ${bpm(ref)} BPM), ${fmt(ref.profile.cycles, 1)} cycles,
          ${ref.profile.fromBeat ? 'beat set manually' : `detection confidence ${Math.round(ref.profile.confidence * 100)}%`},
          person detected in ${Math.round(ref.clean.detectionRate * 100)}% of frames</li>
        <li>Your video: cycle ${fmt(stu.profile.period)} s (≈ ${bpm(stu)} BPM), ${fmt(stu.profile.cycles, 1)} cycles,
          detection confidence ${Math.round(stu.profile.confidence * 100)}%, person detected in ${Math.round(stu.clean.detectionRate * 100)}% of frames</li>
        <li>Cycles are overlaid in phase (shift ${cmp.shift}/64), so tempo differences are compensated.</li>
      </ul>
      <button type="button" id="export">Export reference pose data (JSON)</button>
    </details>`;

  const canvases = [...el.querySelectorAll<HTMLCanvasElement>('.charts canvas')];
  const draw = (cursor?: number) =>
    canvases.forEach((c, i) => {
      const f = cmp.features[i];
      drawCycleChart(
        c,
        {
          refMean: f.refMean,
          refStd: f.refStd,
          stu: f.stu,
          binScore: f.binScore,
          leftMask: cmp.leftMask,
          scale: f.def.scale,
          unit: f.def.unit,
          counts: ref.profile.fromBeat,
        },
        cursor,
      );
    });
  draw();
  player = new OverlayPlayer($('player'), ref, stu, cmp, stuUrl, (phase) => draw(phase));

  $('export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(ref.track)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'reference.pose.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function row(f: FeatureResult): string {
  const cell = (v: number) => `<td class="${v >= 80 ? 'good' : v >= 60 ? 'warn' : 'bad'}">${Math.round(v)}%</td>`;
  return `<tr><td>${esc(f.def.label)}</td>${cell(f.score)}${cell(f.scoreLeft)}${cell(f.scoreRight)}</tr>`;
}

function fmt(v: number, d = 2): string {
  return v.toFixed(d);
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

