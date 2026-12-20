/**
 * Knie-Technik der Bachata als Zeitverlauf (Grad Beugung, 0 = gestreckt).
 *
 *  - Auf der Zählzeit setzt der Fuß mit weichem Knie auf (LAND).
 *  - Bis zum „&“ streckt sich dieses Bein, man drückt sich aus dem Knie hoch (STRAIGHT).
 *    Dadurch hebt sich die Hüfte auf dieser Seite.
 *  - Das andere Knie gibt gleichzeitig nach (SOFT), die Hüfte sinkt dort.
 *  - Tap: kein Gewichtswechsel. Das Standbein bleibt gestreckt, das tippende Knie weich.
 *
 * Wird von der Übungsseite (Animation) und von synthChoreo (eingebaute Referenz) verwendet,
 * damit beide dieselbe Kniebewegung haben.
 */
import type { Foot } from './footwork';

export const KNEE_LAND = 20;
export const KNEE_STRAIGHT = 5;
export const KNEE_SOFT = 28;
/** Bis zum „&“ gestreckt: Anteil eines Schlags */
export const PUSH_UP_BEATS = 0.5;

/** Zeitpunkt, an dem das Gewicht auf einem Fuß ankommt (Schritt oder Gewichtswechsel, kein Tap) */
export interface WeightEvent {
  foot: Foot;
  t: number;
}

export type KneePhase = 'push-up' | 'straight' | 'soft' | 'landing';

const sm = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

/**
 * Kniebeugung beider Beine zum Zeitpunkt t. `beat` = Länge eines Schlags in derselben
 * Einheit wie t (Sekunden oder Schläge). `events` aufsteigend nach t sortiert.
 */
export function kneeFlex(t: number, events: WeightEvent[], beat: number): Record<Foot, { deg: number; phase: KneePhase }> {
  let lastL: WeightEvent | undefined;
  let lastR: WeightEvent | undefined;
  let nextL: WeightEvent | undefined;
  let nextR: WeightEvent | undefined;
  for (const e of events) {
    if (e.t <= t) {
      if (e.foot === 'L') lastL = e;
      else lastR = e;
    } else {
      if (e.foot === 'L' && !nextL) nextL = e;
      if (e.foot === 'R' && !nextR) nextR = e;
      if (nextL && nextR) break;
    }
  }
  const leg = (own?: WeightEvent, other?: WeightEvent, next?: WeightEvent): { deg: number; phase: KneePhase } => {
    if (!own && !other) return { deg: 12, phase: 'soft' };
    if (own && (!other || own.t > other.t)) {
      // Standbein: weich aufgesetzt, dann bis zum „&“ hochdrücken
      const u = (t - own.t) / (PUSH_UP_BEATS * beat);
      return { deg: KNEE_LAND + (KNEE_STRAIGHT - KNEE_LAND) * sm(u), phase: u < 1 ? 'push-up' : 'straight' };
    }
    // Spielbein: gibt nach, sobald das andere Bein das Gewicht übernimmt
    const u = other ? (t - other.t) / (0.3 * beat) : 1;
    let deg = KNEE_STRAIGHT + (KNEE_SOFT - KNEE_STRAIGHT) * sm(u);
    let phase: KneePhase = 'soft';
    // Kurz vor dem Aufsetzen schon auf Landehaltung
    if (next && next.t - t < 0.2 * beat) {
      deg += (KNEE_LAND - deg) * sm(1 - (next.t - t) / (0.2 * beat));
      phase = 'landing';
    }
    return { deg, phase };
  };
  return { L: leg(lastL, lastR, nextL), R: leg(lastR, lastL, nextR) };
}

/**
 * Höhe des Hüftgelenks über dem Knöchel für eine Kniebeugung (Grad), bei gegebenem
 * waagrechtem Abstand. Oberschenkel und Unterschenkel je `seg` lang.
 */
export function hipHeight(flexDeg: number, horizontal: number, seg: number): number {
  const reach = 2 * seg * Math.cos((flexDeg * Math.PI) / 360);
  return Math.sqrt(Math.max(0.01, reach * reach - horizontal * horizontal));
}
