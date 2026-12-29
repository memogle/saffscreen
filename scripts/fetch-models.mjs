// Build-time download of the two models that aren't on npm, each verified by
// checksum. The extension itself never downloads anything.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { unzipSync } from 'fflate';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed: ${url} (HTTP ${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

function verify(file, hash) {
  const got = sha256(readFileSync(file));
  if (got !== hash) throw new Error(`checksum mismatch for ${file} (${got}); delete it and rebuild`);
  return file;
}

/** MediaPipe multiclass selfie segmenter (Apache-2.0): finds skin vs clothes. */
export async function fetchSegmenterModel() {
  const file = 'vendor/selfie_multiclass_256x256.tflite';
  if (!existsSync(file)) {
    console.log('Downloading segmenter model…');
    mkdirSync('vendor', { recursive: true });
    writeFileSync(
      file,
      await download('https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/1/selfie_multiclass_256x256.tflite'),
    );
  }
  return verify(file, 'c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0');
}

/** NudeNet 3.4 detector (AGPL-3.0): body-part regions. Taken from its PyPI wheel. */
export async function fetchNudeNetModel() {
  const file = 'vendor/nudenet-320n.onnx';
  if (!existsSync(file)) {
    console.log('Downloading NudeNet model…');
    const wheel = await download(
      'https://files.pythonhosted.org/packages/1c/ee/1aa02d44ba958cc77e16ff1e41a0aac5e721037db7bf62b9c9d124917f87/nudenet-3.4.2-py3-none-any.whl',
    );
    if (sha256(wheel) !== '5937dbd84e5d8e5de038f08ffea5a1bb50a08475776bf2b4795914ce0eaf0331') throw new Error('NudeNet wheel checksum mismatch');
    const onnx = unzipSync(new Uint8Array(wheel), { filter: (f) => f.name === 'nudenet/320n.onnx' })['nudenet/320n.onnx'];
    mkdirSync('vendor', { recursive: true });
    writeFileSync(file, onnx);
  }
  return verify(file, 'c15d8273adad2d0a92f014cc69ab2d6c311a06777a55545f2c4eb46f51911f0f');
}
