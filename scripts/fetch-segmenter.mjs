// Downloads the MediaPipe multiclass selfie segmenter once (build time only)
// and verifies it. The extension itself never downloads anything.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const URL_ = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/1/selfie_multiclass_256x256.tflite';
const FILE = 'vendor/selfie_multiclass_256x256.tflite';
const SHA256 = 'c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0';

export async function fetchSegmenterModel() {
  if (!existsSync(FILE)) {
    console.log('Downloading segmenter model…');
    const res = await fetch(URL_);
    if (!res.ok) throw new Error(`segmenter model download failed: HTTP ${res.status}`);
    mkdirSync('vendor', { recursive: true });
    writeFileSync(FILE, Buffer.from(await res.arrayBuffer()));
  }
  const hash = createHash('sha256').update(readFileSync(FILE)).digest('hex');
  if (hash !== SHA256) throw new Error(`segmenter model checksum mismatch (${hash}); delete ${FILE} and rebuild`);
  return FILE;
}
