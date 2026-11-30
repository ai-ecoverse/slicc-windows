import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { NO_ENGINE } from './assets.mjs';
import { harness, packages } from './harness.mjs';

const USERS = [
  { name: 'cone', groups: ['sudo'], homeMode: 0o710, umask: 0o077 },
  { name: 'scoop-site', groups: ['cone'], homeGroup: 'cone', homeMode: 0o2750, umask: 0o027 },
];
const CURL = '/opt/programs/curl.exe';
const runtimes = await packages();
const skip = runtimes ? false : NO_ENGINE;
let h;

before(async () => {
  if (!skip) h = await harness({ runtimes });
});
after(() => h?.close());

test('each user gets a Boxedwine box of their own, and parallel runs all finish', {
  skip,
}, async (t) => {
  const page = await h.page(t, { users: USERS });
  await page.sh('mkdir -p /opt/programs', { cwd: '/' });
  await page.seed('/programs/curl.exe', CURL);

  const cone = (line) => page.sh(line, { cwd: '/home/cone', user: 'cone' });
  const scoop = (line) => page.sh(line, { cwd: '/home/scoop-site', user: 'scoop-site' });

  const own = await cone(
    `printf 'the cone only\\n' > secret.txt && windows ${CURL} -s file:///home/cone/secret.txt`
  );
  assert.equal(own.status, 0, own.stderr);
  assert.equal(own.stdout, 'the cone only\n');

  const denied = await scoop('cat /home/cone/secret.txt; echo "status=$?"');
  assert.match(denied.stdout, /status=1/);
  const other = await scoop(`windows ${CURL} -s file:///home/cone/secret.txt; echo "status=$?"`);
  t.diagnostic(`the scoop's first PE32 run (its own box): ${other.ms} ms`);
  assert.doesNotMatch(other.stdout, /the cone only/);
  assert.match(other.stdout, /status=37/);

  const parallel = await cone(
    `windows ${CURL} --version > a.txt & windows ${CURL} --version > b.txt & wait; head -c 9 a.txt; head -c 9 b.txt`
  );
  assert.equal(parallel.stdout, 'curl 8.15curl 8.15', parallel.stderr);
  const info = await page.tab.evaluate(() =>
    Object.keys(globalThis.harness.active['@ai-ecoverse/slicc-windows'].info().win32)
  );
  assert.equal(info.length, 2);
});
