import './style.css';
import { analyzeTrack, compare, type Comparison, type FeatureResult, type TrackAnalysis } from './analysis/compare';
import type { BeatInfo } from './analysis/cycle';
import { synthSideTrack, synthTrack } from './analysis/synthetic';
import { analyzeFootwork, compareFootwork } from './analysis/footwork';
import { DEFAULT_CHOREO, synthChoreo } from './analysis/footwork-synth';
import { DEFAULT_BPM, EXERCISES, STEP_SCALE, builtinReference, defaultRepeats, exerciseById, repeatSteps } from './analysis/exercises';
import { findPracticeBeat, MIN_MATCH } from './analysis/beat-sync';
import { analyzeTiming } from './analysis/timing';
import { videoSound } from './audio/video-sound';
import { renderBeatResults } from './render/beat';
import { renderChoreoResults } from './render/choreo';
import { esc, focusHtml } from './render/focus';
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

let player: { destroy(): void } | null = null;
let abort: AbortController | null = null;

type Mode = 'hips' | 'choreo' | 'beat';
let mode: Mode = 'hips';

function setMode(next: Mode): void {
  mode = next;
  document.querySelectorAll<HTMLElement>('[data-mode]').forEach((el) => (el.hidden = !el.dataset.mode!.split(' ').includes(mode)));
  // Fußarbeit braucht 30 Bilder/s: kurze Taps gehen bei 15 Bildern/s verloren
  const fast = $<HTMLOptionElement>('q-fast');
  const feet = mode !== 'hips';
  fast.disabled = feet;
  const quality = $<HTMLSelectElement>('quality');
  if (feet && quality.value === 'fast') quality.value = 'standard';
  // Schritte und Takt brauchen links/rechts: Seitenansicht nur für die Hüftbewegung
  for (const which of ['ref', 'stu'] as const) {
    const sel = $<HTMLSelectElement>(`${which}-view`);
    const side = sel.querySelector<HTMLOptionElement>('option[value="side"]')!;
    side.disabled = feet;
    if (feet && sel.value === 'side') sel.value = 'front';
  }
  // Für den Takt zählt nur die Übung, kein Referenzvideo
  $('ref-title').textContent = mode === 'beat' ? 'Exercise' : 'Reference';
  setRefSource(refSource);
  fillExercises();
  player?.destroy();
  player = null;
  $('results').hidden = true;
  $('results').innerHTML = '';
  setStatus('');
}

/* ---------- Reference source: built-in exercise or teacher video ---------- */

type RefSource = 'builtin' | 'video';
let refSource: RefSource = 'builtin';
const usesBuiltin = () => refSource === 'builtin' || mode === 'beat';

function setRefSource(next: RefSource): void {
  refSource = next;
  document.querySelectorAll<HTMLElement>('[data-src]').forEach((el) => (el.hidden = (el.dataset.src === 'builtin') !== usesBuiltin()));
  const radio = document.getElementById(`ref-src-${next}`) as HTMLInputElement | null;
  if (radio) radio.checked = true;
  updateButtons();
}

/** Exercises that work with the current mode (hip analysis needs a repeating 8-count cycle). */
function fillExercises(): void {
  const sel = $<HTMLSelectElement>('ex-select');
  const prev = sel.value;
  const list = EXERCISES.filter((e) => e.modes.includes(mode === 'hips' ? 'hips' : 'choreo'));
  sel.innerHTML = list.map((e) => `<option value="${e.id}">${esc(e.name)} · ${e.counts} counts</option>`).join('');
  if (list.some((e) => e.id === prev)) sel.value = prev;
  updateExerciseHint();
}

function readExercise() {
  const ex = exerciseById($<HTMLSelectElement>('ex-select').value) ?? EXERCISES[0];
  const bpmVal = Number($<HTMLInputElement>('ex-bpm').value);
  const bpm = bpmVal >= 30 && bpmVal <= 200 ? bpmVal : DEFAULT_BPM;
  return { ex, bpm, startRight: $<HTMLInputElement>('ex-right').checked };
}

function updateExerciseHint(): void {
  const { ex, bpm, startRight } = readExercise();
  const reps = defaultRepeats(ex);
  const total = reps * ex.counts;
  $('ex-hint').textContent =
    `Dance “${ex.name}” ${reps === 1 ? 'once' : `${reps} times in a row`} (${total} counts) at about ${bpm} BPM, ` +
    `starting with the ${startRight ? 'right' : 'left'} foot. ` +
    (mode === 'beat'
      ? 'The tempo here must be the tempo you danced to.'
      : 'Your tempo may differ a little. The reference is generated in the same view as your video.');
  const params = new URLSearchParams({ exercise: ex.id, bpm: String(bpm), right: startRight ? '1' : '0' });
  $<HTMLAnchorElement>('ex-practice').href = `./practice.html?${params}`;
}

for (const id of ['ex-select', 'ex-bpm', 'ex-right']) $(id).addEventListener('input', updateExerciseHint);
document.querySelectorAll<HTMLInputElement>('input[name="ref-src"]').forEach((r) => {
  r.id = `ref-src-${r.value}`;
  r.addEventListener('change', () => r.checked && refSource !== r.value && setRefSource(r.value as RefSource));
});

document.querySelectorAll<HTMLInputElement>('input[name="mode"]').forEach((r) =>
  r.addEventListener('change', () => r.checked && setMode(r.value as Mode)),
);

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
    updateButtons();
  });
}

function updateButtons(): void {
  const refReady = usesBuiltin() || !!slots.ref.file;
  $<HTMLButtonElement>('analyze').disabled = !(refReady && slots.stu.file) || !!abort;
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
    let refTrack: PoseTrack;
    let stuTrack: PoseTrack;
    let beat: BeatInfo | undefined;
    let refNote = '';
    if (mode === 'beat') {
      stage = 'Your video';
      await checkBeat(abort.signal, () => (stage = 'Beat'));
      return;
    }
    if (refSource === 'builtin') {
      // Built-in reference: generated in the student's view and frame size, beat known exactly
      stage = 'Your video';
      stuTrack = await getTrack('stu', 'Your video', abort.signal);
      stage = 'Reference';
      const { ex, bpm, startRight } = readExercise();
      const built = builtinReference(ex, { bpm, startRight, view: stuTrack.view, width: stuTrack.width, height: stuTrack.height });
      refTrack = built.track;
      beat = built.beat;
      refNote = ` · reference: built-in “${ex.name}” at ${bpm} BPM`;
    } else {
      refTrack = await getTrack('ref', 'Reference', abort.signal);
      stage = 'Your video';
      stuTrack = await getTrack('stu', 'Your video', abort.signal);
      beat = readBeat();
    }
    setStatus('Comparing …');
    const done = () =>
      setStatus(`Done in ${((performance.now() - started) / 1000).toFixed(0)} s · processed locally (${activeDelegate ?? '–'})${refNote}`);
    if (mode === 'choreo') {
      stage = 'Reference';
      const ref = analyzeFootwork(refTrack);
      stage = 'Your video';
      const stu = analyzeFootwork(stuTrack, { mirrored: $<HTMLInputElement>('stu-mirrored').checked });
      stage = 'Comparison';
      const cmp = compareFootwork(ref, stu, beat);
      done();
      showChoreo(ref, stu, cmp, slots.stu.url);
    } else {
      stage = 'Reference';
      const ref = analyzeTrack(refTrack, beat);
      stage = 'Your video';
      const stu = analyzeTrack(stuTrack);
      const cmp = compare(ref, stu);
      done();
      showResults(ref, stu, cmp, slots.stu.url);
    }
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
  if (mode === 'choreo') return choreoDemo();
  if (mode === 'beat') return beatDemo();
  if ($<HTMLSelectElement>('ref-view').value === 'side') return sideDemo();
  // Teacher: clean, symmetric movement. Student: weak left side, upper body tilts along.
  const ref = analyzeTrack(synthTrack({ seed: 1, period: 4, duration: 24 }), { bpm: 120, firstCountSec: 0 });
  const stu = analyzeTrack(
    synthTrack({ seed: 2, period: 4.3, phaseSec: 1.1, hipTiltL: 3, shiftL: 0.09, shoulderFollow: 0.6, duration: 22 }),
  );
  setStatus('Demo: synthetic movement data (clean teacher, student with a weak left side).');
  showResults(ref, stu, compare(ref, stu), null);
});

/** Beat mode: only the moment each foot lands, measured against the music. */
async function checkBeat(signal: AbortSignal, onBeatStage: () => void): Promise<void> {
  const { ex, bpm, startRight } = readExercise();
  const manual = document.querySelector<HTMLInputElement>('input[name="beat-src"][value="manual"]')!.checked;
  const firstInput = $<HTMLInputElement>('stu-first').value;
  if (manual && firstInput === '') throw new Error('Please set where the first “1” is.');
  // Find the beat first: it takes a second, the movement detection much longer.
  onBeatStage();
  let first = Number(firstInput);
  let source = 'First “1” set by hand.';
  let oneOrFive = false;
  if (!manual) {
    setStatus('Listening for the practice beat …');
    const sound = await videoSound(slots.stu.file!);
    if (!sound) throw new Error('This video has no sound the browser can read. Choose “Another song” and set the first “1” by hand.');
    const hit = findPracticeBeat(sound, bpm, defaultRepeats(ex) * ex.counts);
    if (hit.match < MIN_MATCH) {
      throw new Error(
        `The practice beat at ${bpm} BPM could not be heard clearly in your video. Check the tempo, play it louder, or choose “Another song” and set the first “1” by hand.`,
      );
    }
    first = hit.firstCountSec;
    oneOrFive = !hit.countInHeard;
    source =
      `Practice beat found in the sound of your video (match ${Math.round(hit.match * 100)}%).` +
      (oneOrFive ? ' The count-in was not heard, so counts 1 and 5 cannot be told apart.' : '');
  }
  const track = await getTrack('stu', 'Your video', signal);
  const stu = analyzeFootwork(track, { mirrored: $<HTMLInputElement>('stu-mirrored').checked });
  const beat = { bpm, firstCountSec: first };
  const res = analyzeTiming(stu, ex, beat, { startRight, oneOrFive });
  setStatus(`Done · processed locally (${activeDelegate ?? '–'})`);
  player?.destroy();
  player = { destroy: renderBeatResults($('results'), res, beat, source, slots.stu.url) };
}

/** Demo for the beat mode: the chosen exercise, with the taps rushed. */
function beatDemo(): void {
  const { ex, bpm, startRight } = readExercise();
  const choreo = repeatSteps(ex, defaultRepeats(ex), startRight);
  const beat = { bpm, firstCountSec: 2 };
  const stu = analyzeFootwork(
    synthChoreo({
      seed: 3,
      choreo,
      bpm,
      leadIn: 2,
      stepScale: STEP_SCALE,
      mistakes: choreo.map((s, index) => ({ index, late: (s.beat % 4 === 3 ? -0.16 : 0) + 0.03 * Math.sin(index * 2.3) })),
    }),
  );
  setStatus('Demo: synthetic dancer who rushes counts 4 and 8.');
  player?.destroy();
  player = {
    destroy: renderBeatResults($('results'), analyzeTiming(stu, ex, beat, { startRight }), beat, 'Demo data, no video.', null),
  };
}

for (const r of document.querySelectorAll<HTMLInputElement>('input[name="beat-src"]')) {
  r.addEventListener('change', () => ($('beat-manual').hidden = !(r.value === 'manual' && r.checked)));
}
$('stu-first-set').addEventListener('click', () => {
  $<HTMLInputElement>('stu-first').value = $<HTMLVideoElement>('stu-preview').currentTime.toFixed(2);
});

/** Side-view demo: the student keeps the knees too straight, stays flat and leans forward. */
function sideDemo(): void {
  const ref = analyzeTrack(synthSideTrack({ seed: 1, period: 4, duration: 24 }), { bpm: 120, firstCountSec: 1.5 });
  const stu = analyzeTrack(synthSideTrack({ seed: 2, period: 4.3, phaseSec: 0.8, kneeBend: 5, kneeExtra: 7, lean: 11, facing: -1, duration: 22 }));
  setStatus('Demo: synthetic side view (student with straight knees, little bounce and leaning forward).');
  showResults(ref, stu, compare(ref, stu), null);
}

/**
 * Demo for the choreography mode: a 32-count Tradicional sequence. The student dances
 * a bit slower and starts later, takes smaller side steps, misses the cross (hook) on
 * count 2, puts weight on a tap, is late once and uses the wrong foot once.
 */
function choreoDemo(): void {
  const at = (beat: number) => DEFAULT_CHOREO.findIndex((s) => s.beat === beat);
  const ref = analyzeFootwork(synthChoreo({ seed: 1, bpm: 124 }));
  const stu = analyzeFootwork(
    synthChoreo({
      seed: 2,
      bpm: 116,
      leadIn: 2.2,
      stepScale: 0.6,
      labelSwapProb: 0.01,
      mistakes: [
        { index: at(3), kind: 'step' },
        { index: at(12), late: 0.2 },
        { index: at(17), to: 'side' },
        { index: at(26), wrongFoot: true },
      ],
    }),
  );
  const cmp = compareFootwork(ref, stu, { bpm: 124, firstCountSec: 1.5 });
  setStatus('Demo: synthetic choreography (32 counts: side basic, forward/back, hook, box). The student makes a few mistakes on purpose.');
  showChoreo(ref, stu, cmp, null);
}

function showChoreo(
  ref: ReturnType<typeof analyzeFootwork>,
  stu: ReturnType<typeof analyzeFootwork>,
  cmp: ReturnType<typeof compareFootwork>,
  stuUrl: string | null,
): void {
  player?.destroy();
  const cleanup = renderChoreoResults($('results'), ref, stu, cmp, stuUrl);
  player = { destroy: cleanup };
}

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
      ${
        cmp.sides
          ? `<div class="score ${grade(cmp.left)}"><span>Left side</span><strong>${pct(cmp.left)}</strong></div>
      <div class="score ${grade(cmp.right)}"><span>Right side</span><strong>${pct(cmp.right)}</strong></div>`
          : cmp.features
              .map((f) => `<div class="score ${grade(f.score)}"><span>${esc(f.def.short[0].toUpperCase() + f.def.short.slice(1))}</span><strong>${pct(f.score)}</strong></div>`)
              .join('')
      }
    </div>
    ${cmp.warnings.length ? `<ul class="warnings">${cmp.warnings.map((w) => `<li>⚠️ ${esc(w)}</li>`).join('')}</ul>` : ''}
    ${focusHtml(cmp.feedback)}

    <h3>Playback with overlay</h3>
    <div id="player" class="player"></div>

    <h3>Features in detail</h3>
    <table class="features">
      <thead><tr><th>Feature</th><th>Overall</th>${cmp.sides ? '<th>Left</th><th>Right</th>' : ''}</tr></thead>
      <tbody>${cmp.features.map((f) => row(f, cmp.sides)).join('')}</tbody>
    </table>
    ${
      cmp.sides
        ? '<p class="hint">“Left/Right” = the phase in which the hip is over the left or right leg (from the dancer’s point of view).</p>'
        : '<p class="hint">Side view: left and right can’t be told apart reliably from the side, so knee bend is the average of both knees.</p>'
    }
    ${
      cmp.sides
        ? '<p class="hint">Knee bend from the front or back is an estimate. For exact knee angles, bounce and posture, compare side-view videos.</p>'
        : ''
    }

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
          sides: cmp.sides,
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

function row(f: FeatureResult, sides: boolean): string {
  const cell = (v: number) => `<td class="${v >= 80 ? 'good' : v >= 60 ? 'warn' : 'bad'}">${Math.round(v)}%</td>`;
  return `<tr><td>${esc(f.def.label)}</td>${cell(f.score)}${sides ? cell(f.scoreLeft) + cell(f.scoreRight) : ''}</tr>`;
}

function fmt(v: number, d = 2): string {
  return v.toFixed(d);
}



/* ---------- Start: preset from a link of the practice page (?ref=builtin&exercise=…&bpm=…&right=1&mode=choreo) ---------- */
{
  const q = new URLSearchParams(location.search);
  const m = q.get('mode');
  if (m === 'choreo' || m === 'hips' || m === 'beat') {
    const radio = document.querySelector<HTMLInputElement>(`input[name="mode"][value="${m}"]`);
    if (radio) radio.checked = true;
    setMode(m);
  } else fillExercises();
  const ex = q.get('exercise');
  if (ex && exerciseById(ex)) $<HTMLSelectElement>('ex-select').value = ex;
  const bpm = Number(q.get('bpm'));
  if (bpm >= 30 && bpm <= 200) $<HTMLInputElement>('ex-bpm').value = String(bpm);
  if (q.has('right')) $<HTMLInputElement>('ex-right').checked = q.get('right') === '1';
  setRefSource(q.get('ref') === 'video' ? 'video' : 'builtin');
  updateExerciseHint();
}
