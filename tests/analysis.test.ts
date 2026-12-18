import { describe, expect, it } from 'vitest';
import { analyzeTrack, compare } from '../src/analysis/compare';
import { synthTrack } from '../src/analysis/synthetic';

const teacher = () => synthTrack({ seed: 1, period: 4 });

describe('Zyklus-Erkennung', () => {
  it('findet die Dauer eines 8er-Zyklus', () => {
    for (const period of [3.2, 4, 5]) {
      const a = analyzeTrack(synthTrack({ period, duration: 26 }));
      expect(Math.abs(a.profile.period - period) / period).toBeLessThan(0.03);
      expect(a.profile.cycles).toBeGreaterThan(3);
    }
  });

  it('nutzt vorgegebenen Takt, wenn BPM gesetzt sind', () => {
    const a = analyzeTrack(teacher(), { bpm: 120, firstCountSec: 0 });
    expect(a.profile.period).toBeCloseTo(4, 5);
    expect(a.profile.fromBeat).toBe(true);
  });

  it('meldet zu kurze Videos verständlich', () => {
    expect(() => analyzeTrack(synthTrack({ duration: 4, stillSec: 0.5 }))).toThrow(/Zyklen|kurz|Wiederholungen/);
  });
});

describe('Vergleich mit der Referenz', () => {
  it('bewertet eine gleiche Bewegung hoch – trotz anderem Tempo, Start, Größe und Position', () => {
    const ref = analyzeTrack(teacher());
    const stu = analyzeTrack(
      synthTrack({ seed: 7, period: 4.6, phaseSec: 1.3, torsoPx: 180, width: 1080, height: 1920, duration: 28 }),
    );
    const c = compare(ref, stu);
    expect(c.overall).toBeGreaterThan(85);
    expect(c.feedback.some((f) => f.level === 'bad')).toBe(false);
  });

  it('erkennt eine schwache linke Seite', () => {
    const ref = analyzeTrack(teacher());
    const stu = analyzeTrack(synthTrack({ seed: 3, hipTiltL: 2, shiftL: 0.08, phaseSec: 0.7 }));
    const c = compare(ref, stu);
    const tilt = c.features.find((f) => f.def.key === 'hipTilt')!;
    expect(tilt.scoreLeft).toBeLessThan(tilt.scoreRight - 20);
    expect(c.left).toBeLessThan(c.right - 15);
    expect(c.feedback.map((f) => f.text).join('\n')).toMatch(/linken Seite kippt deine Hüfte zu wenig/);
    expect(c.feedback.map((f) => f.text).join('\n')).toMatch(/linke Seite ist deutlich schwächer/);
  });

  it('erkennt eine schwache rechte Seite', () => {
    const ref = analyzeTrack(teacher());
    const stu = analyzeTrack(synthTrack({ seed: 4, hipTiltR: 2, shiftR: 0.08 }));
    const c = compare(ref, stu);
    expect(c.right).toBeLessThan(c.left - 15);
    expect(c.feedback.map((f) => f.text).join('\n')).toMatch(/rechten Seite kippt deine Hüfte zu wenig/);
  });

  it('erkennt einen mitkippenden Oberkörper', () => {
    const ref = analyzeTrack(teacher());
    const stu = analyzeTrack(synthTrack({ seed: 5, shoulderFollow: 0.9 }));
    const c = compare(ref, stu);
    const sh = c.features.find((f) => f.def.key === 'shoulderTilt')!;
    expect(sh.score).toBeLessThan(70);
    expect(c.feedback.map((f) => f.text).join('\n')).toMatch(/Oberkörper kippt mit/);
  });

  it('vergleicht Rückenansicht und Frontansicht gleichwertig', () => {
    const ref = analyzeTrack(teacher());
    const stu = analyzeTrack(synthTrack({ seed: 9, view: 'back', phaseSec: 2.1 }));
    const c = compare(ref, stu);
    expect(c.overall).toBeGreaterThan(85);

    const weakLeftBack = analyzeTrack(synthTrack({ seed: 9, view: 'back', hipTiltL: 2, shiftL: 0.08 }));
    const c2 = compare(ref, weakLeftBack);
    expect(c2.left).toBeLessThan(c2.right - 15);
  });
});
