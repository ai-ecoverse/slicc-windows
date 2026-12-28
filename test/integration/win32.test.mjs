import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { NO_ENGINE } from './assets.mjs';
import { HOME, harness, packages } from './harness.mjs';

const URL_ONE = 'http://fixture.test/fixtures/hello.txt';
const runtimes = await packages();
const skip = runtimes ? false : NO_ENGINE;
let h;

before(async () => {
  if (!skip) h = await harness({ runtimes });
});
after(() => h?.close());

async function seven(t) {
  const page = await h.page(t);
  await page.sh(`mkdir -p ${HOME}`, { cwd: '/' });
  await page.seed('/programs/curl.exe', `${HOME}/curl.exe`);
  return page;
}

test('runs the official win32 curl.exe in Boxedwine', { skip }, async (t) => {
  for (const { name, version } of runtimes) t.diagnostic(`${name} ${version}`);
  const page = await seven(t);
  const cold = await page.sh('windows ./curl.exe --version');
  t.diagnostic(`cold --version: ${cold.ms} ms`);
  assert.equal(cold.status, 0, cold.stderr);
  assert.match(cold.stdout, /^curl 8\.15\.0 \(i686-w64-mingw32\)/);

  const warm = await page.sh('windows ./curl.exe --version');
  t.diagnostic(`warm --version: ${warm.ms} ms`);
  assert.equal(warm.status, 0, warm.stderr);

  const get = await page.sh(`windows ./curl.exe -s ${URL_ONE}`);
  assert.equal(get.stdout, 'hello from the fixture\n', get.stderr);

  const config = await page.sh(`printf 'url = "${URL_ONE}"\\n' | windows ./curl.exe -s -K -`);
  t.diagnostic(`-K - from stdin: ${config.ms} ms`);
  assert.equal(config.stdout, 'hello from the fixture\n', config.stderr);

  const status = await page.sh('windows ./curl.exe --no-such-option 2>/dev/null; echo "status=$?"');
  assert.equal(status.stdout, 'status=2\n');

  const refused = await page.sh(
    'windows ./curl.exe -s http://127.0.0.1:1/; echo "status=$?"; ./curl.exe -s http://127.0.0.1:1/ && echo downloaded'
  );
  assert.equal(refused.stdout, 'status=7\n', refused.stderr);

  const stderr = await page.sh('windows ./curl.exe --no-such-option 2>&1 >/dev/null | head -1');
  assert.match(stderr.stdout, /option --no-such-option: is unknown/);

  const zipped = await page.sh(
    `mkdir -p /home/username && cp curl.exe /home/username/ && cd /home/username && printf 'in the zip dir\\n' > note.txt && windows ./curl.exe -s file:///home/username/note.txt`
  );
  assert.equal(zipped.stdout, 'in the zip dir\n', zipped.stderr);

  const written = await page.sh(`windows ./curl.exe -s -o out.json ${URL_ONE} && cat out.json`);
  assert.equal(written.stdout, 'hello from the fixture\n', written.stderr);
});
