import { describe, expect, it } from 'vitest';
import { heavyVideoWarning, readVideoInfo } from '../src/pose/videoinfo';

// Minimal MP4 builder: just enough boxes for the header parser.
const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const u16 = (v: number) => [(v >>> 8) & 255, v & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const box = (type: string, ...body: number[][]) => {
  const content = body.flat();
  return [...u32(content.length + 8), ...ascii(type), ...content];
};

function fakeMp4(codec: string, width: number, height: number, fps: number, seconds: number): Blob {
  const timescale = 90000;
  const samples = Math.round(fps * seconds);
  const hdlr = box('hdlr', u32(0), u32(0), ascii('vide'), new Array(12).fill(0), [0]);
  const mdhd = box('mdhd', u32(0), u32(0), u32(0), u32(timescale), u32(timescale * seconds), u32(0));
  const visualEntry = box(codec, new Array(6).fill(0), u16(1), new Array(16).fill(0), u16(width), u16(height), new Array(50).fill(0));
  const stsd = box('stsd', u32(0), u32(1), visualEntry);
  const stts = box('stts', u32(0), u32(1), u32(samples), u32(Math.round(timescale / fps)));
  const moov = box('moov', box('trak', box('mdia', mdhd, hdlr, box('minf', box('stbl', stsd, stts)))));
  // moov after mdat, as phones write it
  return new Blob([new Uint8Array([...box('ftyp', ascii('isom'), u32(0)), ...box('mdat', new Array(1000).fill(7)), ...moov])]);
}

describe('readVideoInfo', () => {
  it('reads codec, size, fps and duration from the MP4 header (moov at the end)', async () => {
    const info = await readVideoInfo(fakeMp4('hvc1', 3840, 2160, 60, 10));
    expect(info).toMatchObject({ codec: 'hvc1', width: 3840, height: 2160 });
    expect(info!.fps).toBeCloseTo(60, 1);
    expect(info!.duration).toBeCloseTo(10, 3);
  });

  it('returns null for data that is not an MP4', async () => {
    expect(await readVideoInfo(new Blob([new Uint8Array(100)]))).toBeNull();
  });
});

describe('heavyVideoWarning', () => {
  it('warns for 4K 60 fps HEVC phone recordings', () => {
    const w = heavyVideoWarning({ codec: 'hvc1', width: 3840, height: 2160, fps: 60, duration: 10 });
    expect(w).toContain('4K, 60 fps, HEVC');
    expect(w).toContain('1080p at 30 fps');
  });
  it('accepts 1080p at 30 fps', () => {
    expect(heavyVideoWarning({ codec: 'avc1', width: 1080, height: 1920, fps: 30, duration: 10 })).toBeNull();
  });
});
