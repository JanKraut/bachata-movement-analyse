/** Ein Körperpunkt in normalisierten Bildkoordinaten (0..1), wie MediaPipe ihn liefert. */
export interface Landmark {
  x: number;
  y: number;
  z: number;
  /** Sichtbarkeit 0..1 */
  v: number;
  /**
   * 3D-Weltkoordinaten in Metern (MediaPipe worldLandmarks, Ursprung Hüftmitte, y nach unten).
   * Fehlt bei alten Exporten und synthetischen Daten.
   */
  w?: [number, number, number];
}

export interface PoseFrame {
  /** Zeit im Video in Sekunden */
  t: number;
  /** 33 Landmarks oder null, wenn keine Person erkannt wurde */
  lm: Landmark[] | null;
}

/**
 * Front = Tänzer schaut zur Kamera, Rücken = Kamera hinter dem Tänzer,
 * Seite = Kamera seitlich (90°) zum Tänzer.
 */
export type View = 'front' | 'back' | 'side';

/** Front und Rücken liefern dieselben Merkmale, die Seitenansicht eigene. */
export type ViewFamily = 'frontal' | 'side';
export const viewFamily = (v: View): ViewFamily => (v === 'side' ? 'side' : 'frontal');

export interface PoseTrack {
  frames: PoseFrame[];
  /** Videobreite und -höhe in Pixeln (für unverzerrte Winkel) */
  width: number;
  height: number;
  fps: number;
  duration: number;
  view: View;
}

/** MediaPipe-Pose-Indizes, die wir verwenden. */
export const LM = {
  NOSE: 0,
  L_SHOULDER: 11,
  R_SHOULDER: 12,
  L_ELBOW: 13,
  R_ELBOW: 14,
  L_WRIST: 15,
  R_WRIST: 16,
  L_HIP: 23,
  R_HIP: 24,
  L_KNEE: 25,
  R_KNEE: 26,
  L_ANKLE: 27,
  R_ANKLE: 28,
  L_HEEL: 29,
  R_HEEL: 30,
  L_FOOT: 31,
  R_FOOT: 32,
} as const;

export const LANDMARK_COUNT = 33;

/** Punkte, die für die Hüftanalyse sichtbar sein müssen. */
export const CORE_POINTS = [
  LM.L_SHOULDER,
  LM.R_SHOULDER,
  LM.L_HIP,
  LM.R_HIP,
  LM.L_KNEE,
  LM.R_KNEE,
  LM.L_ANKLE,
  LM.R_ANKLE,
];

/** Verbindungen für das Skelett. */
export const SKELETON_EDGES: [number, number][] = [
  [LM.L_SHOULDER, LM.R_SHOULDER],
  [LM.L_SHOULDER, LM.L_ELBOW],
  [LM.L_ELBOW, LM.L_WRIST],
  [LM.R_SHOULDER, LM.R_ELBOW],
  [LM.R_ELBOW, LM.R_WRIST],
  [LM.L_SHOULDER, LM.L_HIP],
  [LM.R_SHOULDER, LM.R_HIP],
  [LM.L_HIP, LM.R_HIP],
  [LM.L_HIP, LM.L_KNEE],
  [LM.L_KNEE, LM.L_ANKLE],
  [LM.L_ANKLE, LM.L_HEEL],
  [LM.L_HEEL, LM.L_FOOT],
  [LM.L_ANKLE, LM.L_FOOT],
  [LM.R_HIP, LM.R_KNEE],
  [LM.R_KNEE, LM.R_ANKLE],
  [LM.R_ANKLE, LM.R_HEEL],
  [LM.R_HEEL, LM.R_FOOT],
  [LM.R_ANKLE, LM.R_FOOT],
];

export type FrontalFeatureKey = 'hipTilt' | 'hipShift' | 'shoulderTilt' | 'kneeBendL' | 'kneeBendR';
export type SideFeatureKey = 'kneeBend' | 'bounce' | 'lean';
export type FeatureKey = FrontalFeatureKey | SideFeatureKey;

export const FRONTAL_KEYS: FrontalFeatureKey[] = ['hipTilt', 'hipShift', 'shoulderTilt', 'kneeBendL', 'kneeBendR'];
export const SIDE_KEYS: SideFeatureKey[] = ['kneeBend', 'bounce', 'lean'];
export const FEATURE_KEYS: FeatureKey[] = [...FRONTAL_KEYS, ...SIDE_KEYS];
export const featureKeysFor = (f: ViewFamily): FeatureKey[] => (f === 'side' ? SIDE_KEYS : FRONTAL_KEYS);
