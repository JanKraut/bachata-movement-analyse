/**
 * Der Übungs-Beat (4 Schläge Einzähler, dann Güira und Bongo) als Daten.
 * Die Übungsseite spielt ihn ab, die Takt-Auswertung sucht genau diesen Klang im Video.
 */
export type Sound =
  | { kind: 'guira'; volume: number }
  | { kind: 'bongo'; freq: number; volume: number; dur: number };

/** Schläge Einzähler vor der ersten „1“ */
export const COUNT_IN = 4;

/** Klänge auf der Achtel n (0 = erste „1“, negativ = Einzähler) */
export function soundsAt(n: number): Sound[] {
  const onBeat = n % 2 === 0;
  if (n < 0) return onBeat && n >= -2 * COUNT_IN ? [bongo(520, 0.35, 0.08)] : [];
  const out: Sound[] = [{ kind: 'guira', volume: onBeat ? 0.22 : 0.12 }];
  if (!onBeat) return out;
  const c = (n / 2) % 8;
  if (c === 0 || c === 4) out.push(bongo(75, 0.6, 0.28), bongo(210, 0.35));
  else if (c === 3 || c === 7) out.push(bongo(400, 0.45, 0.1));
  else out.push(bongo(270, 0.32));
  return out;
}

const bongo = (freq: number, volume: number, dur = 0.14): Sound => ({ kind: 'bongo', freq, volume, dur });

/** Einzähler und `counts` Zählzeiten als Tonsignal. Die erste „1“ liegt bei COUNT_IN Schlägen. */
export function renderPracticeBeat(bpm: number, counts: number, rate: number): Float32Array {
  const beat = 60 / bpm;
  const out = new Float32Array(Math.ceil((COUNT_IN + counts) * beat * rate));
  let seed = 1;
  for (let n = -2 * COUNT_IN; n < 2 * counts; n++) {
    const from = Math.round((COUNT_IN + n / 2) * beat * rate);
    for (const s of soundsAt(n)) {
      const dur = s.kind === 'guira' ? 0.06 : s.dur;
      let phase = 0;
      let last = 0;
      for (let i = 0; i < dur * rate && from + i < out.length; i++) {
        const u = i / rate / dur;
        const gain = s.volume * (0.001 / s.volume) ** u;
        if (s.kind === 'guira') {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          const v = seed / 2147483648 - 1;
          out[from + i] += (gain * (v - last)) / 2; // einfacher Hochpass
          last = v;
        } else {
          phase += (2 * Math.PI * s.freq * 0.65 ** u) / rate;
          out[from + i] += gain * Math.sin(phase);
        }
      }
    }
  }
  return out;
}
