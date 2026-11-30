import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bundle } from '@ai-ecoverse/slicc-runtime/bundle';

export const ROOT = resolve(import.meta.dirname, '..');
export const OUT = join(ROOT, 'dist');
export const ENTRIES = [
  ['src/launcher/windows.mjs', 'windows.mjs'],
  ['src/page/index.mjs', 'page.mjs'],
];

export function build(out = OUT) {
  mkdirSync(out, { recursive: true });
  for (const [entry, name] of ENTRIES) writeFileSync(join(out, name), bundle(join(ROOT, entry)));
  copyFileSync(join(ROOT, 'src/page/worker.js'), join(out, 'worker.js'));
  return out;
}

if (process.argv[1] === import.meta.filename) build();
