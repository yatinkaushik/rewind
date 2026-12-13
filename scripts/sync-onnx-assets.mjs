import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rootDir = process.cwd();
const destDir = path.join(rootDir, 'public', 'onnx');

fs.mkdirSync(destDir, { recursive: true });

// Locate onnxruntime-web dist folder reliably under pnpm or npm
let ortDistDir;
try {
  const tfEntry = require.resolve('@huggingface/transformers');
  const tfDir = path.dirname(tfEntry);
  const tfOrtRequire = createRequire(tfEntry);
  try {
    const ortEntry = tfOrtRequire.resolve('onnxruntime-web');
    ortDistDir = path.dirname(ortEntry);
  } catch {
    ortDistDir = tfDir;
  }
} catch (err) {
  console.error('Could not resolve @huggingface/transformers or onnxruntime-web:', err);
  process.exit(1);
}

const filesToCopy = [
  'ort-wasm-simd-threaded.asyncify.mjs',
  'ort-wasm-simd-threaded.asyncify.wasm',
];

// Clean stale unused binaries from previous builds
for (const existing of fs.readdirSync(destDir)) {
  if (!filesToCopy.includes(existing)) {
    fs.rmSync(path.join(destDir, existing), { force: true });
  }
}

let copied = 0;
for (const file of filesToCopy) {
  const src = path.join(ortDistDir, file);
  const dest = path.join(destDir, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, dest);
    copied++;
  } else {
    // Fallback check inside @huggingface/transformers/dist
    const tfAlt = path.join(rootDir, 'node_modules', '@huggingface', 'transformers', 'dist', file);
    if (fs.existsSync(tfAlt)) {
      fs.copyFileSync(tfAlt, dest);
      copied++;
    } else {
      console.warn(`[sync-onnx-assets] Missing optional asset: ${file} in ${ortDistDir}`);
    }
  }
}

console.log(`[sync-onnx-assets] Copied ${copied} ONNX runtime assets to public/onnx/`);

// Also copy PDF.js worker locally for strict MV3 CSP compliance (zero remote worker scripts)
const pdfDestDir = path.join(rootDir, 'public', 'pdf');
fs.mkdirSync(pdfDestDir, { recursive: true });
try {
  const pdfMain = require.resolve('pdfjs-dist/legacy/build/pdf.mjs');
  const pdfWorkerSrc = path.join(path.dirname(pdfMain), 'pdf.worker.min.mjs');
  if (fs.existsSync(pdfWorkerSrc)) {
    fs.copyFileSync(pdfWorkerSrc, path.join(pdfDestDir, 'pdf.worker.min.mjs'));
    console.log('[sync-onnx-assets] Copied pdf.worker.min.mjs (legacy) to public/pdf/');
  }
} catch {
  console.warn('[sync-onnx-assets] pdfjs-dist not resolved; skipping pdf.worker.min.mjs');
}
