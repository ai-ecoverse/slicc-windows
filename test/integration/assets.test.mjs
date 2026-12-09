import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { test } from 'node:test';
import { ARTIFACT, cacheKey, download, RETRY, sha256, ZIPS } from './assets.mjs';

const BODY = Buffer.from('a stand-in for a pinned zip');
const ASSET = {
  url: 'https://assets.test/stand-in.zip',
  bytes: BODY.byteLength,
  sha256: sha256(BODY),
  path: 'stand-in.zip',
};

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

function answers(t, ...replies) {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(url);
    const [status, headers, body = BODY] = replies[Math.min(urls.length, replies.length) - 1];
    return status === 200 ? new Response(body) : new Response('slow down', { status, headers });
  });
  return urls;
}

function sleeper() {
  const waits = [];
  return { waits, sleep: async (ms) => waits.push(ms) };
}

test('download waits out a 429 for its Retry-After and takes the next answer', async (t) => {
  const file = await scratch(t);
  const urls = answers(t, [429, { 'retry-after': '7' }], [200]);
  const { waits, sleep } = sleeper();
  assert.deepEqual(await download(ASSET, file, { sleep }), BODY);
  assert.deepEqual(urls, [ASSET.url, ASSET.url]);
  assert.deepEqual(waits, [7000]);
  assert.deepEqual(await readFile(file), BODY);
});

test('download outlasts three 429s in a row, backing off when no Retry-After says how long', async (t) => {
  const file = await scratch(t);
  const urls = answers(t, [429], [429], [429], [200]);
  const { waits, sleep } = sleeper();
  assert.deepEqual(await download(ASSET, file, { sleep }), BODY);
  assert.equal(urls.length, 4);
  assert.deepEqual(waits, [2000, 4000, 8000]);
});

test('download gives up on a 429 that never ends after its limit of attempts', async (t) => {
  const file = await scratch(t);
  const urls = answers(t, [429, { 'retry-after': '1' }]);
  const { waits, sleep } = sleeper();
  await assert.rejects(download(ASSET, file, { sleep }), { message: `429 ${ASSET.url}` });
  assert.equal(urls.length, RETRY.limited);
  assert.deepEqual(waits, Array(RETRY.limited - 1).fill(1000));
  await assert.rejects(stat(file), { code: 'ENOENT' });
});

test("a 503's Retry-After date is honoured, and no wait is longer than the cap", async (t) => {
  const file = await scratch(t);
  const when = new Date(Date.now() + 30000).toUTCString();
  answers(t, [503, { 'retry-after': when }], [503, { 'retry-after': '3600' }], [200]);
  const { waits, sleep } = sleeper();
  assert.deepEqual(await download(ASSET, file, { sleep }), BODY);
  assert.equal(waits.length, 2);
  assert.ok(waits[0] > 25000 && waits[0] <= 30000, `waited ${waits[0]} ms`);
  assert.equal(waits[1], RETRY.most);
});

test('any other failure backs off exponentially and stops after three attempts', async (t) => {
  const file = await scratch(t);
  const urls = answers(t, [500, { 'retry-after': '7' }]);
  const { waits, sleep } = sleeper();
  await assert.rejects(download(ASSET, file, { sleep }), { message: `500 ${ASSET.url}` });
  assert.equal(urls.length, RETRY.attempts);
  assert.deepEqual(waits, [2000, 4000]);
});

test('a body with the wrong sha256 is never kept', async (t) => {
  const file = await scratch(t);
  const wrong = Buffer.from('a stand-in for a pinned zap');
  answers(t, [200, {}, wrong]);
  const { sleep } = sleeper();
  await assert.rejects(download(ASSET, file, { sleep }), {
    message: `${ASSET.url}: sha256 ${sha256(wrong)}, expected ${ASSET.sha256}`,
  });
  await assert.rejects(stat(file), { code: 'ENOENT' });
});

test("the CI job's artifact fills the cache without the network", async (t) => {
  const file = await scratch(t, { seed: BODY });
  const urls = answers(t, [429]);
  assert.deepEqual(await download(ASSET, file), BODY);
  assert.deepEqual(urls, []);
  assert.deepEqual(await readFile(file), BODY);
});

test('an artifact that fails the sha256 check is passed over for the network', async (t) => {
  const file = await scratch(t, { seed: Buffer.from('a stand-in for a pinned zap') });
  const urls = answers(t, [200]);
  assert.deepEqual(await download(ASSET, file), BODY);
  assert.deepEqual(urls, [ASSET.url]);
});

test("the CI cache key names every cached zip's sha256", () => {
  const key = cacheKey();
  for (const asset of ZIPS) assert.ok(key.includes(asset.sha256.slice(0, 16)), key);
});
