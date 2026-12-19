import './style.css';
import { analyzeTrack, compare, type Comparison, type FeatureResult, type TrackAnalysis } from './analysis/compare';
import type { BeatInfo } from './analysis/cycle';
import { synthTrack } from './analysis/synthetic';
import type { PoseTrack, View } from './analysis/types';
import { activeDelegate, extractPoses, type ModelVariant } from './pose/landmarker';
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
    label.textContent = file ? file.name : 'Video wählen …';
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
  setStatus(`${label}: Modell wird geladen …`);
  const track = await extractPoses(slot.url!, view, {
    ...q,
    signal,
    onPause: (paused) => {
      if (paused) setStatus(`${label}: paused – keep this page open and the screen on to continue.`);
    },
    onProgress: (f) => {
      progress.value = f;
      setStatus(`${label}: Bewegung wird erkannt … ${Math.round(f * 100)} %`);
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
  let stage = 'Referenz';
  try {
    const refTrack = await getTrack('ref', 'Referenz', abort.signal);
    stage = 'Dein Video';
    const stuTrack = await getTrack('stu', 'Dein Video', abort.signal);
    setStatus('Vergleiche …');
    stage = 'Referenz';
    const ref = analyzeTrack(refTrack, readBeat());
    stage = 'Dein Video';
    const stu = analyzeTrack(stuTrack);
    const cmp = compare(ref, stu);
    const secs = ((performance.now() - started) / 1000).toFixed(0);
    setStatus(`Fertig in ${secs} s · Verarbeitung lokal (${activeDelegate ?? '–'})`);
    showResults(ref, stu, cmp, slots.stu.url);
  } catch (err) {
    if ((err as Error).name === 'AbortError') setStatus('Abgebrochen.');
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
  // Lehrer: saubere, symmetrische Bewegung. Schüler: linke Seite schwach, Oberkörper kippt mit.
  const ref = analyzeTrack(synthTrack({ seed: 1, period: 4, duration: 24 }), { bpm: 120, firstCountSec: 0 });
  const stu = analyzeTrack(
    synthTrack({ seed: 2, period: 4.3, phaseSec: 1.1, hipTiltL: 3, shiftL: 0.09, shoulderFollow: 0.6, duration: 22 }),
  );
  setStatus('Demo: künstliche Bewegungsdaten (Lehrer sauber, Schüler mit schwacher linker Seite).');
  showResults(ref, stu, compare(ref, stu), null);
});

function showResults(ref: TrackAnalysis, stu: TrackAnalysis, cmp: Comparison, stuUrl: string | null): void {
  player?.destroy();
  const el = $('results');
  el.hidden = false;
  const pct = (v: number) => `${Math.round(v)} %`;
  const grade = (v: number) => (v >= 80 ? 'good' : v >= 60 ? 'warn' : 'bad');
  const bpm = (a: TrackAnalysis) => Math.round((8 * 60) / a.profile.period);

  el.innerHTML = `
    <h2>Ergebnis</h2>
    <div class="scores">
      <div class="score ${grade(cmp.overall)}"><span>Gesamt</span><strong>${pct(cmp.overall)}</strong></div>
      <div class="score ${grade(cmp.left)}"><span>Seite links</span><strong>${pct(cmp.left)}</strong></div>
      <div class="score ${grade(cmp.right)}"><span>Seite rechts</span><strong>${pct(cmp.right)}</strong></div>
    </div>
    ${cmp.warnings.length ? `<ul class="warnings">${cmp.warnings.map((w) => `<li>⚠️ ${esc(w)}</li>`).join('')}</ul>` : ''}
    <ul class="feedback">${cmp.feedback.map((f) => `<li class="${f.level}">${esc(f.text)}</li>`).join('')}</ul>

    <h3>Wiedergabe mit Overlay</h3>
    <div id="player" class="player"></div>

    <h3>Merkmale im Detail</h3>
    <table class="features">
      <thead><tr><th>Merkmal</th><th>Gesamt</th><th>Links</th><th>Rechts</th></tr></thead>
      <tbody>${cmp.features.map((f) => row(f)).join('')}</tbody>
    </table>
    <p class="hint">„Links/Rechts“ = Phase, in der die Hüfte über dem linken bzw. rechten Bein ist (aus Sicht der Tänzerin bzw. des Tänzers).</p>

    <div class="charts">${cmp.features
      .map(
        (f, i) => `<figure><figcaption>${esc(f.def.label)} <small>${pct(f.score)}</small></figcaption><canvas data-i="${i}"></canvas></figure>`,
      )
      .join('')}</div>
    <p class="legend chart-legend">
      <span class="sw ref"></span> Referenz (Mittel aller Wiederholungen) &nbsp;
      <span class="sw band"></span> natürliche Streuung der Referenz &nbsp;
      <span class="sw stu"></span> du &nbsp;
      <span class="sw marks"></span> Stellen mit Abweichung
    </p>

    <details class="tech">
      <summary>Technische Details</summary>
      <ul>
        <li>Referenz: Zyklus ${fmt(ref.profile.period)} s (≈ ${bpm(ref)} BPM), ${fmt(ref.profile.cycles, 1)} Zyklen,
          ${ref.profile.fromBeat ? 'Takt vorgegeben' : `Erkennungsgüte ${Math.round(ref.profile.confidence * 100)} %`},
          Person in ${Math.round(ref.clean.detectionRate * 100)} % der Bilder erkannt</li>
        <li>Dein Video: Zyklus ${fmt(stu.profile.period)} s (≈ ${bpm(stu)} BPM), ${fmt(stu.profile.cycles, 1)} Zyklen,
          Erkennungsgüte ${Math.round(stu.profile.confidence * 100)} %, Person in ${Math.round(stu.clean.detectionRate * 100)} % der Bilder erkannt</li>
        <li>Zyklen werden phasengleich übereinandergelegt (Verschiebung ${cmp.shift}/64), Tempo-Unterschiede sind damit ausgeglichen.</li>
      </ul>
      <button type="button" id="export">Posedaten der Referenz exportieren (JSON)</button>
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
    a.download = 'referenz.pose.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function row(f: FeatureResult): string {
  const cell = (v: number) => `<td class="${v >= 80 ? 'good' : v >= 60 ? 'warn' : 'bad'}">${Math.round(v)} %</td>`;
  return `<tr><td>${esc(f.def.label)}</td>${cell(f.score)}${cell(f.scoreLeft)}${cell(f.scoreRight)}</tr>`;
}

function fmt(v: number, d = 2): string {
  return v.toFixed(d).replace('.', ',');
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

