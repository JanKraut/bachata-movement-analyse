// Legt die Laufzeit-Dateien für die Pose-Erkennung unter public/ ab, damit die App
// sie vom eigenen Server ausliefert und zur Laufzeit keinen fremden Server kontaktiert.
//  - WebAssembly-Laufzeit: aus node_modules/@mediapipe/tasks-vision kopiert
//  - Pose-Modell: einmalig von Google heruntergeladen (nur beim Einrichten, nicht im Browser)
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wasmSrc = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const wasmDst = join(root, 'public/mediapipe/wasm');
const modelDst = join(root, 'public/models');

const MODELS = {
  'pose_landmarker_lite.task':
    'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',
  'pose_landmarker_full.task':
    'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
};

async function exists(p) {
  try {
    return (await stat(p)).size > 0;
  } catch {
    return false;
  }
}

await mkdir(wasmDst, { recursive: true });
for (const f of [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
]) {
  await copyFile(join(wasmSrc, f), join(wasmDst, f));
}

await mkdir(modelDst, { recursive: true });
for (const [name, url] of Object.entries(MODELS)) {
  const target = join(modelDst, name);
  if (await exists(target)) continue;
  console.log(`Lade Modell ${name} …`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download fehlgeschlagen (${res.status}): ${url}`);
  await writeFile(target, Buffer.from(await res.arrayBuffer()));
}
console.log('Assets bereit: public/mediapipe/wasm, public/models');
