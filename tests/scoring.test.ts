import { describe, expect, it } from 'vitest';
import { analyzeTrack, compare } from '../src/analysis/compare';
import { EXERCISES, STEP_SCALE, builtinReference, exerciseById, repeatSteps } from '../src/analysis/exercises';
import { analyzeFootwork } from '../src/analysis/footwork';
import { synthChoreo } from '../src/analysis/footwork-synth';
import { synthSideTrack, synthTrack } from '../src/analysis/synthetic';
import type { PoseTrack } from '../src/analysis/types';

const SIZE = { width: 720, height: 1280 };
const HIP_EXERCISES = EXERCISES.filter((e) => e.modes.includes('hips'));

function student(id: string, extra: Parameters<typeof synthChoreo>[0] = {}) {
  return synthChoreo({
    choreo: repeatSteps(exerciseById(id)!, 4), bpm: 100, leadIn: 2.3, stepScale: STEP_SCALE, seed: 11, torsoPx: 200, ...SIZE, ...extra,
  });
}
function against(id: string, stu: PoseTrack) {
  const ref = builtinReference(exerciseById(id)!, { bpm: 108, view: stu.view, ...SIZE });
  return compare(analyzeTrack(ref.track, ref.beat), analyzeTrack(stu));
}
/** Kamera um `deg` Grad gedreht */
function rolled(track: PoseTrack, deg: number): PoseTrack {
  const r = (deg * Math.PI) / 180;
  const { width: w, height: h } = track;
  return {
    ...track,
    frames: track.frames.map((f) => ({
      t: f.t,
      lm: f.lm && f.lm.map((p) => {
        const x = (p.x - 0.5) * w;
        const y = (p.y - 0.5) * h;
        return { ...p, x: 0.5 + (x * Math.cos(r) - y * Math.sin(r)) / w, y: 0.5 + (x * Math.sin(r) + y * Math.cos(r)) / h };
      }),
    })),
  };
}

describe('tilted camera', () => {
  for (const ex of HIP_EXERCISES) {
    it(`${ex.id}: a tilted phone does not lower the score`, () => {
      const level = against(ex.id, student(ex.id)).overall;
      for (const deg of [-5, -2, 2, 3, 5]) {
        expect(against(ex.id, rolled(student(ex.id), deg)).overall).toBeGreaterThan(level - 6);
      }
    });
  }
  it('tells the student about it', () => {
    expect(against('basic', rolled(student('basic'), 4)).warnings.join()).toMatch(/Your video: the camera was tilted by about 4°/);
  });
  it('does not mistake a weak side for a tilted camera', () => {
    const weak = analyzeTrack(synthTrack({ seed: 2, hipTiltL: 3, shoulderFollow: 0.6 }));
    expect(weak.roll).toBe(0);
  });
});

describe('knee bend is measured the same way on both sides', () => {
  it('uses 3D for the built-in reference and stays within the knee model', () => {
    const { track, beat } = builtinReference(exerciseById('basic')!, SIZE);
    const a = analyzeTrack(track, beat);
    expect(a.features.kneeMethod).toBe('3d');
    expect(Math.min(...a.profile.mean.kneeBendL)).toBeLessThan(10);
  });
});

describe('side view with the built-in reference', () => {
  it('is a real side view', () => {
    const { track, beat } = builtinReference(exerciseById('fwd')!, { view: 'side', ...SIZE });
    const a = analyzeTrack(track, beat);
    expect(a.features.facing).toBe(1);
    const lean = a.profile.mean.lean.reduce((x, y) => x + y, 0) / a.profile.mean.lean.length;
    expect(lean).toBeGreaterThan(1.5);
    expect(lean).toBeLessThan(4.5);
  });
  for (const ex of HIP_EXERCISES) {
    it(`${ex.id}: correct from the side scores high`, () => {
      expect(against(ex.id, student(ex.id, { view: 'side' })).overall).toBeGreaterThanOrEqual(80);
    });
  }
  it('notices straight knees', () => {
    const c = against('basic', synthSideTrack({ kneeBend: 2, kneeExtra: 2 }));
    expect(c.feedback.map((f) => f.text).join()).toMatch(/knees are straighter/);
  });
});

describe('praise', () => {
  it('never praises a low score', () => {
    const tracks = [0, 1, 2, 3, 4].flatMap((k) => [
      synthTrack({ seed: k + 1, shoulderTilt: k, hipTiltL: 5 + k, hipTiltR: 5 + k }),
      synthTrack({ seed: k + 9, shiftL: 0.05 + 0.03 * k, shiftR: 0.05 + 0.03 * k }),
    ]);
    for (const t of tracks) for (const id of ['basic', 'place', 'fwd']) {
      const c = against(id, t);
      if (c.overall < 70) expect(c.feedback.some((f) => f.level === 'good')).toBe(false);
    }
  });
});

describe('slow practice', () => {
  for (const ex of EXERCISES) for (const bpm of [50, 70, 90, 120]) {
    it(`${ex.id} at ${bpm} BPM: every step is found`, () => {
      const choreo = repeatSteps(ex, 32 / ex.counts);
      const expected = choreo.filter((s) => s.kind !== 'weight');
      const a = analyzeFootwork(synthChoreo({ choreo, bpm, stepScale: STEP_SCALE, noise: 0.001 }));
      expect(a.steps.map((s) => s.foot + s.kind)).toEqual(expected.map((s) => s.foot + s.kind));
    });
  }
});
