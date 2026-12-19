/**
 * Liest Codec, Auflösung und Bildrate direkt aus dem MP4/MOV-Header (moov-Box),
 * ohne das Video zu dekodieren. So können wir schon bei der Auswahl warnen, wenn
 * eine Aufnahme (z. B. 4K/60 HEVC vom Handy) den Browser-Decoder überfordern wird.
 */
export interface VideoInfo {
  codec: string; // z. B. "hvc1", "avc1"
  width: number;
  height: number;
  fps: number;
  duration: number;
}

export async function readVideoInfo(file: Blob): Promise<VideoInfo | null> {
  try {
    const moov = await findTopLevelBox(file, 'moov');
    if (!moov) return null;
    for (const trak of children(moov, 'trak')) {
      const mdia = children(trak, 'mdia')[0];
      if (!mdia) continue;
      const hdlr = children(mdia, 'hdlr')[0];
      if (!hdlr || fourcc(hdlr, 8) !== 'vide') continue;
      const mdhd = children(mdia, 'mdhd')[0];
      const stbl = children(children(mdia, 'minf')[0] ?? empty, 'stbl')[0];
      if (!mdhd || !stbl) continue;

      const v1 = mdhd.getUint8(0) === 1;
      const timescale = mdhd.getUint32(v1 ? 20 : 12);
      const durUnits = v1 ? Number(mdhd.getBigUint64(24)) : mdhd.getUint32(16);
      const duration = timescale ? durUnits / timescale : 0;

      const stsd = children(stbl, 'stsd')[0];
      // stsd: version/flags(4) count(4), dann Eintrag: size(4) format(4) … width @ +32, height @ +34
      const codec = stsd ? fourcc(stsd, 12) : '?';
      const width = stsd ? stsd.getUint16(8 + 32) : 0;
      const height = stsd ? stsd.getUint16(8 + 34) : 0;

      const stts = children(stbl, 'stts')[0];
      let samples = 0;
      if (stts) {
        const n = stts.getUint32(4);
        for (let i = 0; i < n; i++) samples += stts.getUint32(8 + i * 8);
      }
      const fps = duration > 0 ? samples / duration : 0;
      return { codec, width, height, fps, duration };
    }
    return null;
  } catch {
    return null;
  }
}

const empty = new DataView(new ArrayBuffer(0));

async function findTopLevelBox(file: Blob, type: string): Promise<DataView | null> {
  let offset = 0;
  while (offset + 8 <= file.size) {
    const head = new DataView(await file.slice(offset, offset + 16).arrayBuffer());
    let size = head.getUint32(0);
    const name = fourcc(head, 4);
    let headerLen = 8;
    if (size === 1) {
      size = Number(head.getBigUint64(8));
      headerLen = 16;
    } else if (size === 0) {
      size = file.size - offset;
    }
    if (size < headerLen) return null;
    if (name === type) {
      if (size > 64 * 1024 * 1024) return null;
      return new DataView(await file.slice(offset + headerLen, offset + size).arrayBuffer());
    }
    offset += size;
  }
  return null;
}

/** Direkte Kind-Boxen eines Containers mit dem gegebenen Typ (Inhalt ohne Header). */
function children(box: DataView, type: string): DataView[] {
  const out: DataView[] = [];
  let o = 0;
  while (o + 8 <= box.byteLength) {
    let size = box.getUint32(o);
    let headerLen = 8;
    if (size === 1) {
      size = Number(box.getBigUint64(o + 8));
      headerLen = 16;
    } else if (size === 0) {
      size = box.byteLength - o;
    }
    if (size < headerLen || o + size > box.byteLength) break;
    const name = fourcc(box, o + 4);
    if (name === type) out.push(new DataView(box.buffer, box.byteOffset + o + headerLen, size - headerLen));
    o += size;
  }
  return out;
}

/** Vier ASCII-Zeichen ab offset. */
function fourcc(view: DataView, offset: number): string {
  let s = '';
  for (let i = 0; i < 4; i++) s += String.fromCharCode(view.getUint8(offset + i));
  return s;
}

/**
 * Returns an English warning if the recording is likely too heavy for a phone
 * browser to decode frame by frame, otherwise null.
 */
export function heavyVideoWarning(info: VideoInfo): string | null {
  const pixels = info.width * info.height;
  const is4k = pixels > 2560 * 1440;
  const highFps = info.fps > 40;
  const hevc = /^(hvc1|hev1)$/.test(info.codec);
  if (!is4k && !highFps) return null;
  const parts = [
    is4k ? '4K' : `${Math.max(info.width, info.height)}p`,
    highFps ? `${Math.round(info.fps)} fps` : null,
    hevc ? 'HEVC' : null,
  ].filter(Boolean);
  return (
    `This video is ${parts.join(', ')}. Phone browsers often can't analyse videos this large. ` +
    'Please record in 1080p at 30 fps (Pixel: Camera → Settings → Video → resolution 1080p, 30 FPS; ' +
    'iPhone: Settings → Camera → Record Video → 1080p at 30 fps).'
  );
}
