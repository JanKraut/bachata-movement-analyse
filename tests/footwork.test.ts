import { describe, expect, it } from 'vitest';
import { analyzeFootwork, compareFootwork, countLabel, estimateBeat } from '../src/analysis/footwork';
import { DEFAULT_CHOREO, synthChoreo, type ChoreoSynthOptions } from '../src/analysis/footwork-synth';
import type { PoseTrack } from '../src/analysis/types';

const expected = DEFAULT_CHOREO.filter((s) => s.kind !== 'weight');
/** Index in der Choreografie bzw. in den erkannten Schritten für einen Schlag */
const choreoIdx = (beat: number) => DEFAULT_CHOREO.findIndex((s) => s.beat === beat);
const stepIdx = (beat: number) => expected.findIndex((s) => s.beat === beat);
const PLACEMENT: Record<string, string> = {
  side: 'side',
  close: 'together',
  forward: 'forward',
  back: 'back',
  'cross-front': 'cross-front',
  'cross-behind': 'cross-behind',
};

function checkSteps(opts: ChoreoSynthOptions, analyzeOpts = {}) {
  const a = analyzeFootwork(synthChoreo(opts), analyzeOpts);
  expect(a.steps).toHaveLength(expected.length);
  a.steps.forEach((s, k) => {
    const e = expected[k];
    expect(`${k}: ${s.foot} ${s.kind} ${s.placement}`).toBe(`${k}: ${e.foot} ${e.kind} ${PLACEMENT[e.to!]}`);
  });
  return a;
}

/** Simuliert ein mit der Frontkamera aufgenommenes (gespiegeltes) Video. */
function mirrorVideo(track: PoseTrack): PoseTrack {
  const pairs: [number, number][] = [];
  for (let k = 11; k < 33; k += 2) pairs.push([k, k + 1]);
  return {
    ...track,
    frames: track.frames.map((f) => {
      if (!f.lm) return f;
      const lm = f.lm.map((p) => ({ ...p, x: 1 - p.x }));
      for (const [l, r] of pairs) [lm[l], lm[r]] = [lm[r], lm[l]];
      return { t: f.t, lm };
    }),
  };
}

const ref = () => analyzeFootwork(synthChoreo({ seed: 1 }));

describe('Footwork: step detection', () => {
  it('finds every step with the right foot, kind (step/tap) and placement', () => {
    checkSteps({});
  });
  it('works in the back view and with noisy pose points', () => {
    checkSteps({ view: 'back', seed: 4 });
    checkSteps({ noise: 0.008, seed: 12 });
  });
  it('at 15 fps only very short in-place taps may be missed', () => {
    const c = compareFootwork(ref(), analyzeFootwork(synthChoreo({ fps: 15, seed: 13, noise: 0.003 })));
    expect(c.matches.filter((m) => m.status === 'ok').length).toBeGreaterThanOrEqual(28);
    expect(c.matches.filter((m) => m.status !== 'ok').every((m) => m.ref.kind === 'tap')).toBe(true);
  });
  it('keeps left and right apart when the feet cross, even if the pose model mixes up the labels', () => {
    const a = checkSteps({ positionalLabels: true, labelSwapProb: 0.04, seed: 9 });
    expect(a.identityFixes).toBeGreaterThan(5);
  });
  it('handles a mirrored (selfie camera) video when told so', () => {
    const a = analyzeFootwork(mirrorVideo(synthChoreo({ seed: 2 })), { mirrored: true });
    expect(a.steps.map((s) => s.foot).join('')).toBe(expected.map((s) => s.foot).join(''));
  });
});

describe('Footwork: comparison with the reference', () => {
  it('scores the same choreography high despite other tempo, start, size and camera distance', () => {
    const stu = analyzeFootwork(synthChoreo({ seed: 5, bpm: 104, leadIn: 2.7, torsoPx: 220, width: 720, height: 1280 }));
    const c = compareFootwork(ref(), stu);
    expect(c.overall).toBeGreaterThan(92);
    expect(c.matches.every((m) => m.status === 'ok')).toBe(true);
    expect(c.feedback.some((f) => f.level === 'bad')).toBe(false);
  });

  it('finds a late step, a missing step and a wrong foot at the right counts', () => {
    const stu = analyzeFootwork(
      synthChoreo({
        seed: 6,
        bpm: 112,
        leadIn: 2,
        mistakes: [
          { index: choreoIdx(4), late: 0.22 }, // count 5, R side
          { index: choreoIdx(16), missing: true }, // hook section, count 1: L side
          { index: choreoIdx(26), wrongFoot: true }, // box, count 3: L forward -> R
        ],
      }),
    );
    const c = compareFootwork(ref(), stu, { bpm: 120, firstCountSec: 1.5 });
    const text = c.feedback.map((f) => f.text).join('\n');
    expect(c.matches[stepIdx(4)].dt).toBeGreaterThan(0.12);
    expect(c.rhythm.map((f) => f.text).join('\n')).toMatch(/Count 5 at .*right foot.*late/);
    expect(c.matches[stepIdx(16)].status).toBe('missing');
    expect(text).toMatch(/Count 1 at .*no matching step/);
    expect(c.matches[stepIdx(26)].status).toBe('wrong-foot');
    expect(text).toMatch(/Count 3 at .*other foot/);
    expect(c.overall).toBeLessThan(95);
  });

  it('notices a missing cross (hook) and a tap done with weight', () => {
    const stu = analyzeFootwork(
      synthChoreo({ seed: 7, mistakes: [{ index: choreoIdx(17), to: 'side' }, { index: choreoIdx(3), kind: 'step' }] }),
    );
    const c = compareFootwork(ref(), stu, { bpm: 120, firstCountSec: 1.5 });
    const text = c.feedback.map((f) => f.text).join('\n');
    expect(text).toMatch(/Count 2 at .*should be crossing behind, yours is a step to the side/);
    expect(text).toMatch(/Count 4 at .*only taps here/);
  });

  it('judges step size relative to leg length, not to torso length', () => {
    // Längere Beine, entsprechend größere Schritte: gleiche Technik, kein Hinweis auf zu große Schritte
    const long = analyzeFootwork(synthChoreo({ seed: 14, legScale: 1.3, stepScale: 1.3 }));
    const c = compareFootwork(ref(), long);
    expect(c.feedback.map((f) => f.text).join('\n')).not.toMatch(/bigger|smaller/);
    expect(c.overall).toBeGreaterThan(92);
    // Gleiche absolute Schrittweite bei längeren Beinen ist im Verhältnis kleiner
    const same = compareFootwork(ref(), analyzeFootwork(synthChoreo({ seed: 15, legScale: 1.4 })));
    expect(same.feedback.map((f) => f.text).join('\n')).toMatch(/side steps are smaller/);
  });

  it('reports smaller side steps', () => {
    const c = compareFootwork(ref(), analyzeFootwork(synthChoreo({ seed: 8, stepScale: 0.4 })));
    expect(c.feedback.map((f) => f.text).join('\n')).toMatch(/side steps are smaller/);
  });

  it('suspects a mirrored video and is fine once the video is marked as mirrored', () => {
    const track = mirrorVideo(synthChoreo({ seed: 3 }));
    const wrong = compareFootwork(ref(), analyzeFootwork(track));
    expect(wrong.mirroredSuspected).toBe(true);
    expect(wrong.feedback[0].text).toMatch(/mirrored/);
    const right = compareFootwork(ref(), analyzeFootwork(track, { mirrored: true }));
    expect(right.overall).toBeGreaterThan(92);
  });
});

describe('Footwork: counts', () => {
  it('labels counts and half counts', () => {
    expect(countLabel(1.5, 1.5, 0.5)).toBe('1');
    expect(countLabel(3.25, 1.5, 0.5)).toBe('4&');
    expect(countLabel(5.5, 1.5, 0.5)).toBe('1');
  });
  it('estimates the beat from the reference steps', () => {
    const b = estimateBeat(ref().steps);
    expect(b.beatLen).toBeCloseTo(0.5, 2);
    expect(Math.abs(b.firstCount - 1.5)).toBeLessThan(0.1);
  });
});

