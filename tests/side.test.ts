import { describe, expect, it } from 'vitest';
import { analyzeTrack, compare } from '../src/analysis/compare';
import { synthSideTrack, synthTrack } from '../src/analysis/synthetic';

const teacher = () => synthSideTrack({ seed: 1 });
const texts = (c: ReturnType<typeof compare>) => c.feedback.map((f) => f.text).join('\n');
const maxOf = (a: Float64Array) => Math.max(...Array.from(a).filter(Number.isFinite));

describe('Seitenansicht', () => {
  it('findet den 8er-Zyklus über den Schritt-Rhythmus', () => {
    for (const period of [3.2, 4, 5]) {
      const a = analyzeTrack(synthSideTrack({ period, duration: 26 }));
      expect(Math.abs(a.profile.period - period) / period).toBeLessThan(0.03);
      expect(a.profile.family).toBe('side');
    }
  });

  it('erkennt die Blickrichtung', () => {
    expect(analyzeTrack(synthSideTrack({ facing: 1 })).features.facing).toBe(1);
    expect(analyzeTrack(synthSideTrack({ facing: -1 })).features.facing).toBe(-1);
  });

  it('bewertet gleiche Bewegung hoch – trotz Tempo, Start, Größe und Blickrichtung', () => {
    const ref = analyzeTrack(teacher());
    const stu = analyzeTrack(synthSideTrack({ seed: 2, period: 4.5, phaseSec: 0.9, facing: -1, torsoPx: 110, duration: 26 }));
    const c = compare(ref, stu);
    expect(c.overall).toBeGreaterThan(85);
    expect(c.sides).toBe(false);
    expect(c.feedback.some((f) => f.level === 'bad' || f.level === 'warn')).toBe(false);
  });

  it('erkennt zu gerade Knie und zu wenig Auf und Ab', () => {
    const ref = analyzeTrack(teacher());
    const stu = analyzeTrack(synthSideTrack({ seed: 3, kneeBend: 3, kneeExtra: 5, phaseSec: 0.4 }));
    const c = compare(ref, stu);
    expect(c.features.find((f) => f.def.key === 'kneeBend')!.score).toBeLessThan(40);
    expect(c.features.find((f) => f.def.key === 'bounce')!.score).toBeLessThan(70);
    expect(texts(c)).toMatch(/knees are straighter than the teacher's/);
    expect(texts(c)).toMatch(/flatter than the teacher's/);
  });

  it('erkennt zu viel Auf und Ab', () => {
    const ref = analyzeTrack(teacher());
    const stu = analyzeTrack(synthSideTrack({ seed: 4, kneeExtra: 40 }));
    expect(texts(compare(ref, stu))).toMatch(/bounce more than the teacher/);
  });

  it('erkennt Vorlage und Rücklage', () => {
    const ref = analyzeTrack(teacher());
    const fwd = compare(ref, analyzeTrack(synthSideTrack({ seed: 5, lean: 14 })));
    expect(fwd.features.find((f) => f.def.key === 'lean')!.score).toBeLessThan(40);
    expect(texts(fwd)).toMatch(/lean forward more than the teacher/);
    const back = compare(ref, analyzeTrack(synthSideTrack({ seed: 6, lean: -6, facing: -1 })));
    expect(texts(back)).toMatch(/lean back more than the teacher/);
  });

  it('lehnt den Vergleich von Seiten- und Frontansicht ab', () => {
    const side = analyzeTrack(teacher());
    const front = analyzeTrack(synthTrack({ seed: 1 }));
    expect(() => compare(side, front)).toThrow(/side/);
    expect(() => compare(front, side)).toThrow(/side view/);
  });
});

describe('Kniebeugung in der Frontansicht', () => {
  it('misst mit 3D-Daten die Beugung, die im Bild nicht zu sehen ist', () => {
    const flat = analyzeTrack(synthTrack({ kneeDepth: true }));
    const deep = analyzeTrack(synthTrack({ kneeDepth: true, world: true }));
    expect(flat.features.kneeMethod).toBe('2d');
    expect(deep.features.kneeMethod).toBe('3d');
    expect(maxOf(flat.features.kneeBendL)).toBeLessThan(5);
    expect(Math.abs(maxOf(deep.features.kneeBendL) - 24)).toBeLessThan(3);
  });

  it('weist bei geschätzter Kniebeugung auf die Seitenansicht hin', () => {
    const ref = analyzeTrack(synthTrack({ seed: 1, kneeDepth: true, world: true }));
    const stu = analyzeTrack(synthTrack({ seed: 2, kneeDepth: true, world: true, kneeBend: 0, kneeExtra: 2 }));
    expect(texts(compare(ref, stu))).toMatch(/straighter than in the reference.*side view measures it exactly/);
  });
});
