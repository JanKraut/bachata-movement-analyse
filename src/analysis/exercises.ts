/**
 * Eingebaute Übungen für Bachata dominicana tradicional (Solo).
 *
 * Dieselben Definitionen treiben
 *  - die Übungsseite (practice.html, animierte Figur zum Mittanzen) und
 *  - die eingebaute Referenz der Analyse (künstliche Bewegungsdaten statt Lehrervideo).
 * Wer hier eine Übung ändert, ändert also beides gleichzeitig.
 */
import type { BeatInfo } from './cycle';
import type { Foot } from './footwork';
import { DEFAULT_CHOREO, synthChoreo, type ChoreoStep, type Target } from './footwork-synth';
import type { PoseTrack, View } from './types';

export interface Exercise {
  id: string;
  /** Englischer Name (UI) */
  name: string;
  /** Spanischer Name und Länge, z. B. "Básico lateral · 8 counts" */
  subtitle: string;
  /** Zählzeiten pro Durchgang (8, 16 oder 32) */
  counts: number;
  steps: ChoreoStep[];
  /** Technik-Hinweise (UI, Englisch) */
  notes: string[];
  /**
   * Mit welchen Analyse-Modi die eingebaute Referenz funktioniert.
   * 'choreo': Schrittfolge (Fußarbeit). 'hips': Hüftbewegung eines sich wiederholenden 8er-Grundschritts.
   * Die Hüftanalyse erwartet einen 8er-Zyklus, daher nur für Übungen mit 8 Zählzeiten.
   */
  modes: ('choreo' | 'hips')[];
}

const S = (beat: number, foot: Foot, to: Target): ChoreoStep => ({ beat, foot, kind: 'step', to });
const T = (beat: number, foot: Foot, to: Target = 'close'): ChoreoStep => ({ beat, foot, kind: 'tap', to });
const W = (beat: number, foot: Foot): ChoreoStep => ({ beat, foot, kind: 'weight' });
const P = (beat: number, foot: Foot): ChoreoStep => ({ beat, foot, kind: 'step', to: 'place' });

/**
 * Schrittgröße der eingebauten Übungen (Faktor in synthChoreo). Bachata dominicana wird
 * mit kleinen Schritten getanzt; Übungsseite und Referenz nutzen denselben Wert.
 */
export const STEP_SCALE = 0.7;

/** Übungstempo, wenn nichts anderes eingestellt ist */
export const DEFAULT_BPM = 108;

export const EXERCISES: Exercise[] = [
  {
    id: 'basic',
    name: 'Basic side to side',
    subtitle: 'Básico lateral · 8 counts',
    counts: 8,
    steps: [S(0, 'L', 'side'), S(1, 'R', 'close'), S(2, 'L', 'side'), T(3, 'R'), S(4, 'R', 'side'), S(5, 'L', 'close'), S(6, 'R', 'side'), T(7, 'L')],
    notes: [
      'Side, close, side, tap. Then the same to the other side.',
      'Full weight onto every stepping foot. The tap on 4 and 8 carries no weight.',
      'On the tap the hip settles over the standing foot, a small accent, not a big push.',
      'Keep the steps short: about one foot width to the side.',
    ],
    modes: ['choreo', 'hips'],
  },
  {
    id: 'place',
    name: 'Basic in place',
    subtitle: 'Básico en el sitio · 8 counts',
    counts: 8,
    steps: [P(0, 'L'), P(1, 'R'), P(2, 'L'), T(3, 'R'), P(4, 'R'), P(5, 'L'), P(6, 'R'), T(7, 'L')],
    notes: [
      'Marching in place with the bachata rhythm. The feet barely travel.',
      'This is the base for most Dominican footwork: the weight change is all that matters.',
      'Let the knees bend and stretch alternately so the hips move left and right.',
    ],
    modes: ['choreo', 'hips'],
  },
  {
    id: 'fwd',
    name: 'Forward and back',
    subtitle: 'Adelante y atrás · 8 counts',
    counts: 8,
    steps: [S(0, 'L', 'forward'), W(1, 'R'), S(2, 'L', 'close'), T(3, 'R'), S(4, 'R', 'back'), W(5, 'L'), S(6, 'R', 'close'), T(7, 'L')],
    notes: [
      'Rock step: forward, weight back onto the other foot, close, tap.',
      'On 2 and 6 the foot does not move, only the weight goes back.',
      'Stay upright, do not lean with the step.',
    ],
    modes: ['choreo', 'hips'],
  },
  {
    id: 'box',
    name: 'Box',
    subtitle: 'El cuadro · 8 counts',
    counts: 8,
    steps: [S(0, 'L', 'side'), S(1, 'R', 'close'), S(2, 'L', 'forward'), T(3, 'R'), S(4, 'R', 'side'), S(5, 'L', 'close'), S(6, 'R', 'back'), T(7, 'L')],
    notes: [
      'Side, close, forward, tap. Then side, close, back, tap.',
      'Look at the floor view: the feet draw a square over 8 counts.',
      'Keep the forward and back steps as small as the side steps.',
    ],
    modes: ['choreo', 'hips'],
  },
  {
    id: 'cross',
    name: 'Cross behind and in front',
    subtitle: 'Cruzado · 8 counts',
    counts: 8,
    steps: [S(0, 'L', 'side'), S(1, 'R', 'cross-behind'), S(2, 'L', 'side'), T(3, 'R'), S(4, 'R', 'side'), S(5, 'L', 'cross-front'), S(6, 'R', 'side'), T(7, 'L')],
    notes: [
      'On 2 the right foot crosses behind, on 6 the left foot crosses in front.',
      'Hips stay facing the front. The legs cross, the body does not turn.',
      'Put the crossing foot down on the ball of the foot, close to the other heel or toe.',
    ],
    modes: ['choreo', 'hips'],
  },
  {
    id: 'sync',
    name: 'Syncopated basic',
    subtitle: 'Básico con síncopa · 8 counts',
    counts: 8,
    steps: [
      S(0, 'L', 'side'), S(1, 'R', 'close'), S(2, 'L', 'side'), S(2.5, 'R', 'close'), P(3, 'L'),
      S(4, 'R', 'side'), S(5, 'L', 'close'), S(6, 'R', 'side'), S(6.5, 'L', 'close'), P(7, 'R'),
    ],
    notes: [
      'The tap is replaced by three quick weight changes: 3 & 4 and 7 & 8.',
      'Count it out loud: one, two, three-and-four.',
      'The & step is short and light. Keep the bounce on 4, not on the &.',
    ],
    modes: ['choreo', 'hips'],
  },
  {
    id: 'taps',
    name: 'Heel and toe taps',
    subtitle: 'Golpes · 16 counts',
    counts: 16,
    steps: [
      S(0, 'L', 'side'), S(1, 'R', 'close'), S(2, 'L', 'side'), T(3, 'R', 'heel'),
      S(4, 'R', 'side'), S(5, 'L', 'close'), S(6, 'R', 'side'), T(7, 'L', 'heel'),
      T(8, 'L', 'out'), S(9, 'L', 'close'), T(10, 'R', 'out'), S(11, 'R', 'close'),
      T(12, 'L', 'out'), S(13, 'L', 'close'), T(14, 'R', 'out'), S(15, 'R', 'close'),
    ],
    notes: [
      'Counts 1 to 8: basic with a heel tap in front on 4 and 8.',
      'Counts 9 to 16: tap out, close, with alternating feet on every pair of counts.',
      'The tapping foot carries no weight. Only the closing step changes the weight.',
    ],
    modes: ['choreo'],
  },
  {
    id: 'routine',
    name: 'Combination',
    subtitle: 'Combinación · 32 counts',
    counts: 32,
    steps: DEFAULT_CHOREO,
    notes: [
      'Basic, forward and back, cross, box: 8 counts each.',
      'The same 32 counts as the footwork demo of the analysis.',
      'Practise each part on its own first, then run the whole sequence.',
    ],
    modes: ['choreo'],
  },
];

export const exerciseById = (id: string): Exercise | undefined => EXERCISES.find((e) => e.id === id);

/** Seiten tauschen: Die Übung beginnt mit dem rechten Fuß (z. B. für die Rolle der Folgenden). */
export function mirrorSteps(steps: ChoreoStep[]): ChoreoStep[] {
  return steps.map((s) => ({ ...s, foot: s.foot === 'L' ? 'R' : 'L' }));
}

/** Übung mehrmals hintereinander, als eine durchgehende Schrittfolge. */
export function repeatSteps(ex: Exercise, times: number, startRight = false): ChoreoStep[] {
  const base = startRight ? mirrorSteps(ex.steps) : ex.steps;
  const out: ChoreoStep[] = [];
  for (let r = 0; r < times; r++) for (const s of base) out.push({ ...s, beat: s.beat + r * ex.counts });
  return out;
}

/** Wie oft eine Übung für eine Aufnahme wiederholt wird: zusammen 32 Zählzeiten. */
export const defaultRepeats = (ex: Exercise): number => Math.max(1, Math.round(32 / ex.counts));

export interface BuiltinReferenceOptions {
  bpm?: number;
  startRight?: boolean;
  /** Ansicht des Schülervideos: Die Referenz wird in derselben Ansicht erzeugt */
  view?: View;
  /** Bildmaße des Schülervideos (für unverzerrte Winkel) */
  width?: number;
  height?: number;
  repeats?: number;
}

/** Ruhephase vor dem ersten Schritt der eingebauten Referenz (s) */
const LEAD_IN = 1.5;

/**
 * Eingebaute Referenz: künstliche Bewegungsdaten der Übung, wie sie die Übungsseite zeigt.
 * Ersetzt das Lehrervideo. Der Takt ist exakt bekannt und wird mit zurückgegeben.
 */
export function builtinReference(ex: Exercise, o: BuiltinReferenceOptions = {}): { track: PoseTrack; beat: BeatInfo } {
  const bpm = o.bpm ?? DEFAULT_BPM;
  const width = o.width ?? 1080;
  const height = o.height ?? 1920;
  const track = synthChoreo({
    choreo: repeatSteps(ex, o.repeats ?? defaultRepeats(ex), o.startRight),
    bpm,
    view: o.view ?? 'front',
    width,
    height,
    torsoPx: 0.16 * height,
    stepScale: STEP_SCALE,
    leadIn: LEAD_IN,
    tail: 1.5,
    noise: 0.0008,
    seed: 7,
  });
  const { moves: _moves, ...plain } = track;
  return { track: plain, beat: { bpm, firstCountSec: LEAD_IN } };
}
