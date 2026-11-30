import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { HOME, harness, packages } from './harness.mjs';
import { MZ_ONLY, pe } from './pe.mjs';

const ENGINES = ['@ai-ecoverse/wasm-boxedwine', '@ai-ecoverse/boxedwine-fs'];
let h;

before(async () => {
  h = await harness({ runtimes: await packages({ engines: false }) });
});
after(() => h?.close());

async function seven(t) {
  const page = await h.page(t, { without: ENGINES });
  await page.sh(`mkdir -p ${HOME}`, { cwd: '/' });
  return page;
}

test('a PE32 program without the Boxedwine engine names the packages to install', async (t) => {
  const page = await seven(t);
  await page.seed('/programs/curl.exe', `${HOME}/curl.exe`);
  const run = await page.sh('windows ./curl.exe --version');
  assert.equal(run.status, 126);
  assert.equal(run.stdout, '');
  assert.equal(
    run.stderr,
    [
      './curl.exe: a Windows program (PE32 i386, console). Seven can run it with Windows:',
      '  Install / Update → Optional packages → Windows, or: pnpm add -g @ai-ecoverse/wasm-boxedwine @ai-ecoverse/boxedwine-fs',
      '',
    ].join('\n')
  );
});

test('a PE32+ program without slicc-linux and its pieces names all of them', async (t) => {
  const page = await seven(t);
  await page.seed('/programs/curl64.exe', `${HOME}/curl64.exe`);
  const run = await page.sh('windows ./curl64.exe --version');
  assert.equal(run.status, 126);
  const lines = run.stderr.split('\n');
  assert.equal(
    lines[0],
    './curl64.exe: a Windows program (PE32+ x86-64, console). Seven can run it with Linux, Debian Linux root image, x86-64 Linux (box64) and 64-bit Windows (Wine):'
  );
  assert.deepEqual(lines.slice(1, -1), [
    '  Install / Update → Optional packages → Linux, or: pnpm add -g @ai-ecoverse/slicc-linux',
    '  Install / Update → Optional packages → Debian Linux root image, or: pnpm add -g @ai-ecoverse/slicc-debian',
    '  Install / Update → Optional packages → x86-64 Linux (box64), or: pnpm add -g @ai-ecoverse/slicc-box64',
    '  Install / Update → Optional packages → 64-bit Windows (Wine), or: pnpm add -g @ai-ecoverse/wine64-fs',
  ]);
});

test('programs no engine runs are refused with 126 and say why', async (t) => {
  const page = await seven(t);
  await page.write(`${HOME}/arm.exe`, pe('arm64'));
  await page.write(`${HOME}/stub.exe`, MZ_ONLY);
  await page.write(`${HOME}/notes.txt`, new TextEncoder().encode('hello\n'));
  const arm = await page.sh('windows ./arm.exe; echo "status=$?"');
  assert.equal(arm.stdout, 'status=126\n');
  assert.equal(
    arm.stderr,
    "./arm.exe: a Windows program (PE32+ arm64, console). Seven can't run it: seven runs i386 and x86-64 Windows programs only.\n"
  );
  const stub = await page.sh('windows ./stub.exe; echo "status=$?"');
  assert.equal(stub.stdout, 'status=126\n');
  assert.match(
    stub.stderr,
    /^\.\/stub\.exe: a Windows program \(MZ executable\)\. Seven can't run it/
  );
  const text = await page.sh('windows notes.txt; echo "status=$?"');
  assert.equal(text.stdout, 'status=126\n');
  assert.equal(text.stderr, 'windows: notes.txt: not a Windows program\n');
  const usage = await page.sh('windows; echo "status=$?"');
  assert.equal(usage.stdout, 'status=2\n');
  assert.equal(usage.stderr, 'usage: windows <program.exe> [args...]\n');
});

test('without the page module the launcher says the runtime is not running', async (t) => {
  const page = await h.page(t, { without: ENGINES, activate: false });
  await page.sh(`mkdir -p ${HOME}`, { cwd: '/' });
  await page.seed('/programs/curl.exe', `${HOME}/curl.exe`);
  const run = await page.sh('windows ./curl.exe; echo "status=$?"');
  assert.equal(run.stdout, 'status=126\n');
  assert.match(run.stderr, /^windows: the Windows runtime /);
});
