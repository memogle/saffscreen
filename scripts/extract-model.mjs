// Copies the NSFWJS MobileNetV2-Mid graph model out of the nsfwjs npm package
// (where it is shipped as base64 inside .min.js bundles) into plain
// model.json + .bin files, so the extension can load it with
// tf.loadGraphModel(chrome.runtime.getURL(...)) without any network access.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const MODEL = 'mobilenet_v2_mid';

export function extractModel(outDir) {
  const dir = join(outDir, 'models', MODEL);
  if (existsSync(join(dir, 'model.json'))) return dir;
  mkdirSync(dir, { recursive: true });

  // dist/cjs/index.js -> dist/models/<name>
  const base = join(dirname(require.resolve('nsfwjs')), '..', 'models', MODEL);
  const modelJson = require(`${base}/model.min.js`);
  for (const group of modelJson.weightsManifest) {
    for (const path of group.paths) {
      const b64 = require(`${base}/${path}.min.js`);
      writeFileSync(join(dir, path), Buffer.from(b64, 'base64'));
    }
  }
  writeFileSync(join(dir, 'model.json'), JSON.stringify(modelJson));
  return dir;
}
