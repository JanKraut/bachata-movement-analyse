import { AUDIO_RATE } from '../analysis/beat-sync';

/** Tonspur eines Videos lokal auslesen (Mono). null, wenn es keine gibt oder der Browser sie nicht lesen kann. */
export async function videoSound(file: File): Promise<Float32Array | null> {
  try {
    const ctx = new OfflineAudioContext(1, 1, AUDIO_RATE);
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    const out = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < d.length; i++) out[i] += d[i] / buf.numberOfChannels;
    }
    return out;
  } catch (err) {
    console.warn('No readable sound track', err);
    return null;
  }
}
