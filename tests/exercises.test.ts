import { describe, expect, it } from 'vitest';
import { analyzeTrack, compare } from '../src/analysis/compare';
import { EXERCISES, STEP_SCALE, builtinReference, defaultRepeats, exerciseById, repeatSteps } from '../src/analysis/exercises';
import { analyzeFootwork, compareFootwork } from '../src/analysis/footwork';
import { synthChoreo } from '../src/analysis/footwork-synth';

/** Schüler tanzt die Übung: anderes Tempo, späterer Start, etwas kleinere Schritte, Modellfehler. */
function student(id: string, extra: Parameters<typeof synthChoreo>[0] = {}) {
  const ex = exerciseById(id)!;
  return synthChoreo({
    choreo: repeatSteps(ex, defaultRepeats(ex)),
    bpm: 100,
    leadIn: 2.3,
    stepScale: STEP_SCALE * 0.85,
    labelSwapProb: 0.005,
    seed: 11,
    width: 720,
    height: 1280,
    torsoPx: 200,
    ...extra,
  });
}

describe('built-in exercises', () => {
  for (const ex of EXERCISES) {
    it(`${ex.id}: the reference is detected step by step`, () => {
      const { track } = builtinReference(ex, { bpm: 108 });
      const a = analyzeFootwork(track);
      const expected = repeatSteps(ex, defaultRepeats(ex)).filter((s) => s.kind !== 'weight');
      expect(a.steps).toHaveLength(expected.length);
      a.steps.forEach((s, k) => expect(`${k}: ${s.foot} ${s.kind}`).toBe(`${k}: ${expected[k].foot} ${expected[k].kind}`));
    });

    it(`${ex.id}: a student who dances it correctly scores high`, () => {
      const ref = builtinReference(ex, { bpm: 108, width: 720, height: 1280 });
      const cmp = compareFootwork(analyzeFootwork(ref.track), analyzeFootwork(student(ex.id)), ref.beat);
      expect(cmp.overall).toBeGreaterThanOrEqual(85);
    });
  }

  it('wrong placement and a missing step lower the score', () => {
    const ex = exerciseById('cross')!;
    const ref = builtinReference(ex, { bpm: 108, width: 720, height: 1280 });
    const good = compareFootwork(analyzeFootwork(ref.track), analyzeFootwork(student('cross')), ref.beat);
    // Kreuzen hinten wird zum Seitschritt, ein Tap fehlt
    const bad = compareFootwork(
      analyzeFootwork(ref.track),
      analyzeFootwork(student('cross', { mistakes: [{ index: 1, to: 'side' }, { index: 9, to: 'side' }, { index: 11, missing: true }] })),
      ref.beat,
    );
    expect(bad.overall).toBeLessThan(good.overall - 5);
    expect(bad.feedback.some((f) => /missing|crossing/i.test(f.text))).toBe(true);
  });

  it('"start with the right foot" swaps the feet', () => {
    const ex = exerciseById('basic')!;
    const a = analyzeFootwork(builtinReference(ex, { startRight: true }).track);
    expect(a.steps[0].foot).toBe('R');
    expect(a.steps[3]).toMatchObject({ foot: 'L', kind: 'tap' });
  });

  it('the reference follows the view of the student video', () => {
    const ex = exerciseById('basic')!;
    const { track } = builtinReference(ex, { view: 'back', width: 1280, height: 720 });
    expect(track).toMatchObject({ view: 'back', width: 1280, height: 720 });
    expect(analyzeFootwork(track).steps[0].foot).toBe('L');
  });

  for (const ex of EXERCISES.filter((e) => e.modes.includes('hips'))) {
    it(`${ex.id}: works as reference for the hip analysis`, () => {
      const ref = builtinReference(ex, { bpm: 108, width: 720, height: 1280 });
      const r = analyzeTrack(ref.track, ref.beat);
      const s = analyzeTrack(student(ex.id, { stepScale: STEP_SCALE }));
      expect(compare(r, s).overall).toBeGreaterThanOrEqual(80);
    });
  }
});

describe('slow tempo', () => {
  it('the built-in reference can be generated at 40 BPM', () => {
    const ex = exerciseById('basic')!;
    const ref = builtinReference(ex, { bpm: 40 });
    const stu = builtinReference(ex, { bpm: 40, view: 'front' });
    expect(ref.beat.bpm).toBe(40);
    expect(stu.track.frames.length).toBeGreaterThan(0);
  });
});
