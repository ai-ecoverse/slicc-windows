import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { test } from 'node:test';
import { ARTIFACT, cacheKey, download, RETRY, sha256, ZIPS } from './assets.mjs';

const BODY = Buffer.from('a stand-in for a pinned zip');
const WRONG = Buffer.from('a stand-in for a pinned zap');
const ASSET = { bytes: BODY.byteLength, sha256: sha256(BODY), path: 'stand-in.zip' };

async function scratch(t, { seed } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'slicc-windows-assets-'));
  const was = env.SLICC_ARTIFACTS;
  delete env.SLICC_ARTIFACTS;
  if (seed) {
    env.SLICC_ARTIFACTS = join(dir, 'artifacts');
    await mkdir(join(env.SLICC_ARTIFACTS, ARTIFACT), { recursive: true });
    await writeFile(join(env.SLICC_ARTIFACTS, ARTIFACT, ASSET.path), seed);
  }
  t.after(async () => {
    if (was === undefined) delete env.SLICC_ARTIFACTS;
    else env.SLICC_ARTIFACTS = was;
    await rm(dir, { recursive: true, force: true });
  });
  return join(dir, 'cache', ASSET.path);
}

async function answers(t, ...replies) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ path: req.url, headers: req.headers });
    const [status, headers = {}, body = BODY] = replies[Math.min(seen.length, replies.length) - 1];
    res.writeHead(status, headers).end(status === 200 ? body : 'slow down');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${server.address().port}/stand-in.zip`;
  return { asset: { ...ASSET, url }, seen };
}

function sleeper() {
  const waits = [];
  return { waits, sleep: async (ms) => waits.push(ms) };
}

test('download waits out a 429 for its Retry-After and takes the next answer', async (t) => {
  const file = await scratch(t);
  const { asset, seen } = await answers(t, [429, { 'retry-after': '7' }], [200]);
  const { waits, sleep } = sleeper();
  assert.deepEqual(await download(asset, file, { sleep }), BODY);
  assert.equal(seen.length, 2);
  assert.deepEqual(waits, [7000]);
  assert.deepEqual(await readFile(file), BODY);
});

test('download sends no Sec-Fetch header, which web.archive.org answers with 429', async (t) => {
  const file = await scratch(t);
  const { asset, seen } = await answers(t, [200]);
  await download(asset, file);
  const sent = Object.keys(seen[0].headers);
  assert.deepEqual(
    sent.filter((name) => name.startsWith('sec-fetch-')),
    [],
    sent.join(' ')
  );
});

test('download outlasts three 429s in a row, backing off when no Retry-After says how long', async (t) => {
  const file = await scratch(t);
  const { asset, seen } = await answers(t, [429], [429], [429], [200]);
  const { waits, sleep } = sleeper();
  assert.deepEqual(await download(asset, file, { sleep }), BODY);
  assert.equal(seen.length, 4);
  assert.deepEqual(waits, [2000, 4000, 8000]);
});

test('download gives up on a 429 that never ends after its limit of attempts', async (t) => {
  const file = await scratch(t);
  const { asset, seen } = await answers(t, [429, { 'retry-after': '1' }]);
  const { waits, sleep } = sleeper();
  await assert.rejects(download(asset, file, { sleep }), { message: `429 ${asset.url}` });
  assert.equal(seen.length, RETRY.limited);
  assert.deepEqual(waits, Array(RETRY.limited - 1).fill(1000));
  await assert.rejects(stat(file), { code: 'ENOENT' });
});

test("a 503's Retry-After date is honoured, and no wait is longer than the cap", async (t) => {
  const file = await scratch(t);
  const when = new Date(Date.now() + 30000).toUTCString();
  const { asset } = await answers(
    t,
    [503, { 'retry-after': when }],
    [503, { 'retry-after': '3600' }],
    [200]
  );
  const { waits, sleep } = sleeper();
  assert.deepEqual(await download(asset, file, { sleep }), BODY);
  assert.equal(waits.length, 2);
  assert.ok(waits[0] > 25000 && waits[0] <= 30000, `waited ${waits[0]} ms`);
  assert.equal(waits[1], RETRY.most);
});

test('any other failure backs off exponentially and stops after three attempts', async (t) => {
  const file = await scratch(t);
  const { asset, seen } = await answers(t, [500, { 'retry-after': '7' }]);
  const { waits, sleep } = sleeper();
  await assert.rejects(download(asset, file, { sleep }), { message: `500 ${asset.url}` });
  assert.equal(seen.length, RETRY.attempts);
  assert.deepEqual(waits, [2000, 4000]);
});

test('download follows a redirect to the file', async (t) => {
  const file = await scratch(t);
  const { asset, seen } = await answers(t, [302, { location: '/moved/stand-in.zip' }], [200]);
  assert.deepEqual(await download(asset, file), BODY);
  assert.deepEqual(
    seen.map(({ path }) => path),
    ['/stand-in.zip', '/moved/stand-in.zip']
  );
});

test('a body with the wrong sha256 is never kept', async (t) => {
  const file = await scratch(t);
  const { asset } = await answers(t, [200, {}, WRONG]);
  const { sleep } = sleeper();
  await assert.rejects(download(asset, file, { sleep }), {
    message: `${asset.url}: sha256 ${sha256(WRONG)}, expected ${asset.sha256}`,
  });
  await assert.rejects(stat(file), { code: 'ENOENT' });
});

test('a second source is asked only after the first one has failed, and is checked the same way', async (t) => {
  const file = await scratch(t);
  const { sleep } = sleeper();
  const first = await answers(t, [404]);
  const second = await answers(t, [200]);
  const wrong = await answers(t, [200, {}, WRONG]);
  const from = (one, two) => ({ ...one.asset, fallback: two.asset.url });
  await assert.rejects(download(from(first, wrong), file, { sleep }), {
    message: `404 ${first.asset.url}; ${wrong.asset.url}: sha256 ${sha256(WRONG)}, expected ${ASSET.sha256}`,
  });
  await assert.rejects(stat(file), { code: 'ENOENT' });
  assert.deepEqual(await download(from(first, second), file, { sleep }), BODY);
  assert.equal(second.seen.length, 1);
  await rm(file);
  assert.deepEqual(await download(from(second, wrong), file, { sleep }), BODY);
  assert.equal(second.seen.length, 2);
  assert.equal(wrong.seen.length, RETRY.attempts);
});

test("the CI job's artifact fills the cache without the network", async (t) => {
  const file = await scratch(t, { seed: BODY });
  const { asset, seen } = await answers(t, [429]);
  assert.deepEqual(await download(asset, file), BODY);
  assert.deepEqual(seen, []);
  assert.deepEqual(await readFile(file), BODY);
});

test('an artifact that fails the sha256 check is passed over for the network', async (t) => {
  const file = await scratch(t, { seed: WRONG });
  const { asset, seen } = await answers(t, [200]);
  assert.deepEqual(await download(asset, file), BODY);
  assert.equal(seen.length, 1);
});

test("the CI cache key names every cached zip's sha256", () => {
  const key = cacheKey();
  for (const asset of ZIPS) assert.ok(key.includes(asset.sha256.slice(0, 16)), key);
});
