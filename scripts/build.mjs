import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { extractModel } from './extract-model.mjs';
import { fetchNudeNetModel, fetchSegmenterModel } from './fetch-models.mjs';

const watch = process.argv.includes('--watch');
const zip = process.argv.includes('--zip');
const out = 'dist';

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync('static', out, { recursive: true });
extractModel(out);
cpSync(await fetchSegmenterModel(), `${out}/models/selfie_multiclass_256x256.tflite`);
cpSync(await fetchNudeNetModel(), `${out}/models/nudenet-320n.onnx`);
mkdirSync(`${out}/ort`, { recursive: true });
for (const f of ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'])
  cpSync(`node_modules/onnxruntime-web/dist/${f}`, `${out}/ort/${f}`);
mkdirSync(`${out}/mediapipe`, { recursive: true });
for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm', 'vision_wasm_nosimd_internal.js', 'vision_wasm_nosimd_internal.wasm'])
  cpSync(`node_modules/@mediapipe/tasks-vision/wasm/${f}`, `${out}/mediapipe/${f}`);
mkdirSync(`${out}/wasm`, { recursive: true });
for (const f of ['tfjs-backend-wasm-simd.wasm', 'tfjs-backend-wasm-threaded-simd.wasm', 'tfjs-backend-wasm.wasm']) cpSync(`node_modules/@tensorflow/tfjs-backend-wasm/dist/${f}`, `${out}/wasm/${f}`);

const common = {
  outdir: out,
  bundle: true,
  target: 'chrome116',
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
  legalComments: 'none',
  logLevel: 'info',
  // onnxruntime-web: load its wasm glue from ort/ instead of inlining it.
  conditions: ['onnxruntime-web-use-extern-wasm'],
  define: { 'process.env.SAFF_BACKEND': JSON.stringify(process.env.SAFF_BACKEND ?? 'auto') },
};
const builds = [
  // Extension pages and the service worker are ES modules.
  { ...common, format: 'esm', entryPoints: { background: 'src/background.ts', offscreen: 'src/offscreen.ts', popup: 'src/popup.ts' } },
  // The content script is injected as a classic script.
  { ...common, format: 'iife', entryPoints: { content: 'src/content.ts', 'shadow-hook': 'src/shadow-hook.ts' } },
];

if (watch) {
  for (const b of builds) await (await esbuild.context(b)).watch();
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
  if (zip) {
    const { version } = JSON.parse(readFileSync(`${out}/manifest.json`, 'utf8'));
    const file = `safekran-${version}.zip`;
    rmSync(file, { force: true });
    execFileSync('zip', ['-qr', `../${file}`, '.'], { cwd: out });
    console.log(`Wrote ${file}`);
  }
}
