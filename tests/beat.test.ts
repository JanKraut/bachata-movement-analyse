import { describe, expect, it } from 'vitest';
import { AUDIO_RATE, MIN_MATCH, findPracticeBeat } from '../src/analysis/beat-sync';
import { EXERCISES, STEP_SCALE, exerciseById, repeatSteps } from '../src/analysis/exercises';
import { analyzeFootwork, compareFootwork } from '../src/analysis/footwork';
import { synthChoreo, type ChoreoMistake } from '../src/analysis/footwork-synth';
import { gaussian } from '../src/analysis/synthetic';
import { analyzeTiming } from '../src/analysis/timing';
import { renderPracticeBeat } from '../src/audio/practice-beat';

/** Handyaufnahme im Raum: leiser, ohne Tiefen, mit Hall und Rauschen. Die erste „1“ liegt bei `one`. */
function recording(bpm: number, one: number, noise: number, seconds = 45): Float32Array {
  const beat = renderPracticeBeat(bpm, 32, AUDIO_RATE);
  const rnd = gaussian(3);
  const from = Math.round((one - (4 * 60) / bpm) * AUDIO_RATE);
  const dry = new Float32Array(seconds * AUDIO_RATE);
  beat.forEach((v, i) => from + i >= 0 && from + i < dry.length && (dry[from + i] = 0.3 * v));
  const out = new Float32Array(dry.length);
  let low = 0;
  dry.forEach((v, i) => {
    low += 0.12 * (v - low);
    out[i] = v - low + 0.4 * (dry[i - 900] ?? 0) + 0.25 * (dry[i - 2300] ?? 0) + noise * rnd();
  });
  return out;
}

describe('finding the practice beat in the sound of a video', () => {
  for (const bpm of [50, 80, 108, 140]) {
    it(`finds the first 1 at ${bpm} BPM`, () => {
      const m = findPracticeBeat(recording(bpm, 8.37, 0.01, 60), bpm);
      expect(m.match).toBeGreaterThan(MIN_MATCH);
      expect(m.countInHeard).toBe(true);
      expect(Math.abs(m.firstCountSec - 8.37)).toBeLessThan(0.03);
    });
  }
  it('works when the video starts after the count-in', () => {
    const m = findPracticeBeat(recording(108, -1, 0.01), 108);
    expect(m.countInHeard).toBe(false);
    const cycle = (4 * 60) / 108; // 1 und 5 klingen gleich
    const off = (((m.firstCountSec + 1) % cycle) + cycle) % cycle;
    expect(Math.min(off, cycle - off)).toBeLessThan(0.03);
  });
  it('does not find a beat in noise, silence or at a clearly different tempo', () => {
    const rnd = gaussian(5);
    expect(findPracticeBeat(new Float32Array(30 * AUDIO_RATE).map(() => 0.1 * rnd()), 108).match).toBeLessThan(MIN_MATCH);
    expect(findPracticeBeat(new Float32Array(30 * AUDIO_RATE), 108).match).toBeLessThan(MIN_MATCH);
    expect(findPracticeBeat(recording(90, 8, 0.01), 108).match).toBeLessThan(MIN_MATCH);
  });
});

const BPM = 100;
const ONE = 2.3;
function dance(id: string, o: { late?: (beat: number, i: number) => number; shift?: number; right?: boolean; bpm?: number } = {}) {
  const ex = exerciseById(id)!;
  const bpm = o.bpm ?? BPM;
  const choreo = repeatSteps(ex, 32 / ex.counts, o.right);
  const mistakes: ChoreoMistake[] = choreo.map((s, index) => ({ index, late: o.late?.(s.beat, index) ?? 0 }));
  const track = synthChoreo({ choreo, bpm, leadIn: ONE + ((o.shift ?? 0) * 60) / bpm, stepScale: STEP_SCALE, seed: 5, mistakes });
  return analyzeTiming(analyzeFootwork(track), ex, { bpm, firstCountSec: ONE });
}
const first = (a: ReturnType<typeof dance>) => a.feedback[0].text;

describe('on the beat', () => {
  for (const ex of EXERCISES) {
    it(`${ex.id}: on the beat scores high, slow and fast`, () => {
      for (const bpm of [60, 100, 130]) {
        const a = dance(ex.id, { bpm });
        expect(a.score).toBeGreaterThan(90);
        expect(a.countShift).toBe(0);
        expect(a.feedback[0].level).toBe('good');
      }
    });
  }
  it('late and early', () => {
    const late = dance('basic', { late: () => 0.18 });
    expect(late.mean).toBeCloseTo(0.18, 1);
    expect(late.score).toBeLessThan(65);
    expect(first(late)).toMatch(/after the beat/);
    expect(first(dance('basic', { late: () => -0.18 }))).toMatch(/before the beat/);
  });
  it('starting on count 3 instead of 1', () => {
    const a = dance('basic', { shift: 2 });
    expect(a.countShift).toBe(2);
    expect(a.score).toBeLessThanOrEqual(60);
    expect(first(a)).toMatch(/count 3 instead of count 1/);
  });
  it('starting with the other foot', () => {
    expect(first(dance('basic', { right: true }))).toMatch(/half a pattern off/);
  });
  it('getting faster than the music', () => {
    const a = dance('basic', { late: (b) => -0.01 * b });
    expect(a.drift).toBeLessThan(-0.2);
    expect(first(a)).toMatch(/faster than the music/);
  });
  it('one count that always comes early', () => {
    const a = dance('basic', { late: (b) => (b % 8 === 3 ? -0.16 : 0) });
    expect(first(a)).toMatch(/^Count 4: usually .* earlier/);
    expect(first(dance('basic', { late: (b) => (b % 4 === 3 ? -0.16 : 0) }))).toMatch(/^Counts 4 and 8: usually/);
  });
  it('gives no verdict when the body is often not detected', () => {
    const ex = exerciseById('basic')!;
    const track = synthChoreo({ choreo: repeatSteps(ex, 4), bpm: BPM, leadIn: ONE, stepScale: STEP_SCALE });
    track.frames = track.frames.map((f, i) => (i % 60 < 15 ? { ...f, lm: null } : f));
    expect(() => analyzeTiming(analyzeFootwork(track), ex, { bpm: BPM, firstCountSec: ONE })).toThrow(/not enough to judge/);
  });
  it('gives no verdict for a different exercise', () => {
    const track = synthChoreo({ choreo: repeatSteps(exerciseById('taps')!, 2), bpm: 77, leadIn: ONE, stepScale: STEP_SCALE });
    expect(() => analyzeTiming(analyzeFootwork(track), exerciseById('basic')!, { bpm: BPM, firstCountSec: ONE })).toThrow(/do not fit/);
  });
  it('is not part of the steps score', () => {
    const ex = exerciseById('basic')!;
    const choreo = repeatSteps(ex, 4);
    const make = (late: number) => analyzeFootwork(synthChoreo({
      choreo, bpm: BPM, stepScale: STEP_SCALE, mistakes: choreo.map((_, index) => ({ index, late: index % 2 ? late : -late })),
    }));
    const c = compareFootwork(make(0), make(0.1));
    expect(c.overall).toBeGreaterThan(90);
    expect(c.feedback.some((f) => /late|early/.test(f.text))).toBe(false);
  });
});
