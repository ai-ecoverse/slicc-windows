import assert from 'node:assert/strict';
import { env } from 'node:process';
import { after, before, test } from 'node:test';
import { NO_ENGINE } from './assets.mjs';
import { HOME, harness, packages } from './harness.mjs';
import { pe } from './pe.mjs';

const URL_ONE = 'http://fixture.test/fixtures/hello.txt';
const runtimes = env.SLICC_KERNEL_TARBALL ? await packages() : null;
const skip = !env.SLICC_KERNEL_TARBALL
  ? 'needs SLICC_KERNEL_TARBALL, a slicc-kernel with binfmt rules by magic'
  : !runtimes && NO_ENGINE;
let h;

before(async () => {
  if (!skip) h = await harness({ runtimes });
});
after(() => h?.close());

test('the pe-mz rule runs a Windows program by its path, as if it were native', {
  skip,
}, async (t) => {
  const page = await h.page(t);
  await page.sh(`mkdir -p ${HOME}`, { cwd: '/' });
  await page.seed('/programs/curl.exe', `${HOME}/curl.exe`);
  await page.write(`${HOME}/arm.exe`, pe('arm64'));

  const rule = await page.sh('cat /proc/sys/fs/binfmt_misc/pe-mz');
  assert.equal(rule.status, 0, rule.stderr);
  assert.match(rule.stdout, /windows-binfmt/);
  assert.match(rule.stdout, /4d5a/);

  const version = await page.sh('./curl.exe --version');
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout, /^curl 8\.15\.0 \(i686-w64-mingw32\)/);

  const config = await page.sh(`printf 'url = "${URL_ONE}"\\n' | ./curl.exe -s -K - | head -c 5`);
  assert.equal(config.stdout, 'hello', config.stderr);

  const status = await page.sh('./curl.exe --no-such-option 2>/dev/null; echo "status=$?"');
  assert.equal(status.stdout, 'status=2\n');

  const arm = await page.sh('./arm.exe; echo "status=$?"');
  assert.equal(arm.stdout, 'status=126\n');
  assert.match(
    arm.stderr,
    /^\.\/arm\.exe: a Windows program \(PE32\+ arm64, console\)\. Seven can't run it/
  );
});
