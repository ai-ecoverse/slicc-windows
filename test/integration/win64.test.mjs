import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { env } from 'node:process';
import { after, before, test } from 'node:test';
import { HOME, harness, packages } from './harness.mjs';

const URL_ONE = 'http://fixture.test/fixtures/hello.txt';
const NEEDED = [
  'ai-ecoverse-slicc-linux-',
  'ai-ecoverse-wasm-unkernel-',
  'ai-ecoverse-slicc-debian-',
  'ai-ecoverse-slicc-box64-',
  'ai-ecoverse-wine64-fs-',
];

async function linuxTarballs() {
  const dirs = (env.SLICC_LINUX_TARBALLS ?? '').split(':').filter(Boolean);
  const found = new Map();
  for (const dir of dirs)
    for (const name of await readdir(dir).catch(() => []))
      for (const prefix of NEEDED)
        if (name.startsWith(prefix) && name.endsWith('.tgz')) found.set(prefix, join(dir, name));
  return NEEDED.every((prefix) => found.has(prefix)) ? [...found.values()] : null;
}

const tarballs = await linuxTarballs();
const skip = tarballs
  ? false
  : 'needs SLICC_LINUX_TARBALLS: directories with the slicc-linux, wasm-unkernel, slicc-debian, slicc-box64 and wine64-fs tarballs';
let h;

before(async () => {
  if (!skip) h = await harness({ runtimes: await packages({ engines: false, tarballs }) });
});
after(() => h?.close());

test('runs the official win64 curl.exe in Wine on box64 in the Debian guest', {
  skip,
}, async (t) => {
  const page = await h.page(t);
  await page.sh(`mkdir -p ${HOME}`, { cwd: '/' });
  await page.seed('/programs/curl64.exe', `${HOME}/curl64.exe`);

  const cold = await page.sh('windows ./curl64.exe --version');
  t.diagnostic(`cold --version (box, layers, prefix): ${cold.ms} ms`);
  assert.equal(cold.status, 0, cold.stderr);
  assert.match(cold.stdout, /^curl 8\.23\.0 \(x86_64-w64-mingw32\)/);

  const warm = await page.sh('windows ./curl64.exe --version');
  t.diagnostic(`warm --version: ${warm.ms} ms`);
  assert.equal(warm.status, 0, warm.stderr);

  const config = await page.sh(`printf 'url = "${URL_ONE}"\\n' | windows ./curl64.exe -s -K -`);
  t.diagnostic(`-K - from stdin: ${config.ms} ms`);
  assert.equal(config.stdout, 'hello from the fixture\n', config.stderr);

  const status = await page.sh(
    'windows ./curl64.exe --no-such-option 2>/dev/null; echo "status=$?"'
  );
  assert.equal(status.stdout, 'status=2\n');

  const written = await page.sh(
    `windows ./curl64.exe -s -o out64.json ${URL_ONE} && cat out64.json`
  );
  assert.equal(written.stdout, 'hello from the fixture\n', written.stderr);

  const info = () =>
    page.tab.evaluate(() => globalThis.harness.active['@ai-ecoverse/slicc-windows'].info().win64);
  const first = await info();
  t.diagnostic(JSON.stringify(first));
  assert.equal(first.persistent, true);

  await page.reload();
  await page.sh(`mkdir -p ${HOME}`, { cwd: '/' });
  await page.seed('/programs/curl64.exe', `${HOME}/curl64.exe`);
  const reloaded = await page.sh('windows ./curl64.exe --version');
  t.diagnostic(`after a reload, --version with the kept prefix: ${reloaded.ms} ms`);
  assert.equal(reloaded.status, 0, reloaded.stderr);
  const kept = await info();
  t.diagnostic(JSON.stringify(kept));
  assert.equal(Object.values(kept.cached).every(Boolean), true);
});
