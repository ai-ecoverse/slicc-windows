import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { get as plain } from 'node:http';
import { get as secure } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { env } from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const ROOT = resolve(import.meta.dirname, '../..');
export const CACHE = join(ROOT, 'node_modules/.cache/slicc-windows');

export const CURL_WIN32 = {
  url: 'https://github.com/ai-ecoverse/slicc-windows/releases/download/test-files/curl-8.15.0_5-win32-mingw.zip',
  fallback:
    'https://web.archive.org/web/20260104161912id_/https://curl.se/windows/dl-8.15.0_5/curl-8.15.0_5-win32-mingw.zip',
  official: 'https://curl.se/windows/dl-8.15.0_5/curl-8.15.0_5-win32-mingw.zip',
  bytes: 8131851,
  sha256: '54980467bfc32b8bca5c01a34fd1b383caa90918968c7d292c5f5c905ed02aa5',
  member: 'curl-8.15.0_5-win32-mingw/bin/curl.exe',
  path: 'curl-8.15.0_5-win32-mingw.zip',
};

export const CURL_WIN64 = {
  url: 'https://curl.se/windows/dl-8.23.0_10/curl-8.23.0_10-win64-mingw.zip',
  sha256: '7157104332c15c80edba0359446584cb317c63f4c3cf5e569b76ecad5aa0e197',
  member: 'curl-8.23.0_10-win64-mingw/bin/curl.exe',
  path: 'curl-8.23.0_10-win64-mingw.zip',
};

export const WINE_FS = {
  url: 'https://boxedwine.org/v2/48/TinyCore15Wine11.0-web.zip',
  bytes: 96629131,
  sha256: 'be55b078d6937d4ad5d0fb45d152307121b193a6e51c43d7cab3ae26e001d64e',
  path: 'TinyCore15Wine11.0-web.zip',
};

export const ENGINE_FILES = ['boxedwine.js', 'boxedwine.wasm'];
export const ENGINE_PACKAGES = ['@ai-ecoverse/wasm-boxedwine', '@ai-ecoverse/boxedwine-fs'];

export const ARTIFACT = 'windows-assets';
export const ZIPS = [CURL_WIN32, CURL_WIN64];
export const RETRY = { attempts: 3, limited: 6, base: 2000, most: 120000 };

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export const cacheKey = () =>
  `slicc-windows-assets-${ZIPS.map((asset) => asset.sha256.slice(0, 16)).join('-')}`;

async function have(path, bytes) {
  const info = await stat(path).catch(() => null);
  return Boolean(info?.isFile() && (bytes === undefined || info.size === bytes));
}

function checked({ bytes, sha256: want }, body, from) {
  if (bytes !== undefined && body.byteLength !== bytes)
    throw new Error(`${from}: ${body.byteLength} bytes, expected ${bytes}`);
  const got = sha256(body);
  if (want && got !== want) throw new Error(`${from}: sha256 ${got}, expected ${want}`);
  return body;
}

async function keep(path, body) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.part`, body);
  await rename(`${path}.part`, path);
  return body;
}

async function seeded(asset) {
  if (!env.SLICC_ARTIFACTS) return null;
  const file = join(env.SLICC_ARTIFACTS, ARTIFACT, asset.path);
  try {
    return checked(asset, await readFile(file), file);
  } catch {
    return null;
  }
}

function told(response) {
  const after = [429, 503].includes(response?.status) && response.headers['retry-after'];
  if (!after) return NaN;
  return /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now();
}

function pause(response, attempt) {
  const asked = told(response);
  const ms = Number.isNaN(asked) ? RETRY.base * 2 ** (attempt - 1) : asked;
  return Math.min(Math.max(ms, 0), RETRY.most);
}

function request(url, hops = 5) {
  return new Promise((done, failed) => {
    const get = url.startsWith('https:') ? secure : plain;
    const options = { signal: AbortSignal.timeout(300000) };
    get(url, options, (response) => {
      const { statusCode: status, headers } = response;
      if (status >= 300 && status < 400 && headers.location && hops > 0) {
        response.resume();
        done(request(new URL(headers.location, url).href, hops - 1));
        return;
      }
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => done({ status, headers, body: Buffer.concat(chunks) }));
      response.on('error', failed);
    }).on('error', failed);
  });
}

async function fetched(asset, url, sleep) {
  for (let attempt = 1; ; attempt++) {
    let response;
    try {
      response = await request(url);
      if (response.status < 200 || response.status >= 300)
        throw new Error(`${response.status} ${url}`);
      return checked(asset, response.body, url);
    } catch (error) {
      if (attempt >= (response?.status === 429 ? RETRY.limited : RETRY.attempts)) throw error;
      await sleep(pause(response, attempt));
    }
  }
}

export async function download(asset, path, { sleep = delay } = {}) {
  if (await have(path, asset.bytes)) return readFile(path);
  const seed = await seeded(asset);
  if (seed) return keep(path, seed);
  const failures = [];
  for (const url of [asset.url, asset.fallback].filter(Boolean)) {
    const body = await fetched(asset, url, sleep).catch((error) => {
      failures.push(error);
      return null;
    });
    if (body) return keep(path, body);
  }
  throw new Error(failures.map(({ message }) => message).join('; '), { cause: failures.at(-1) });
}

export async function zips() {
  for (const asset of ZIPS) await download(asset, join(CACHE, asset.path));
}

async function member(asset, out) {
  if (await have(out)) return readFile(out);
  const zip = join(CACHE, asset.path);
  await download(asset, zip);
  const { stdout } = await run('unzip', ['-p', zip, asset.member], {
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
  });
  await mkdir(dirname(out), { recursive: true });
  await writeFile(`${out}.part`, stdout);
  await rename(`${out}.part`, out);
  return stdout;
}

export async function programs() {
  const curl32 = join(CACHE, 'programs/curl.exe');
  const curl64 = join(CACHE, 'programs/curl64.exe');
  await member(CURL_WIN32, curl32);
  await member(CURL_WIN64, curl64);
  return { dir: join(CACHE, 'programs'), files: ['curl.exe', 'curl64.exe'] };
}

async function packed(dir, out) {
  await mkdir(out, { recursive: true });
  const { stdout } = await run('npm', ['pack', '--ignore-scripts', '--pack-destination', out], {
    cwd: dir,
    maxBuffer: 16 * 1024 * 1024,
  });
  return join(out, stdout.trim().split('\n').at(-1));
}

async function fakePackage(name, version, files, slicc) {
  const scratch = await mkdtemp(join(tmpdir(), 'slicc-windows-pkg-'));
  try {
    for (const [to, from] of files) {
      await mkdir(dirname(join(scratch, to)), { recursive: true });
      await cp(from, join(scratch, to));
    }
    const manifest = { name, version, license: 'GPL-2.0-or-later', files: ['engine', 'fs'], slicc };
    await writeFile(join(scratch, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    return await packed(scratch, join(CACHE, 'tarballs'));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export const NO_ENGINE =
  'set SLICC_TARBALLS to a directory with the wasm-boxedwine and boxedwine-fs tarballs, or SLICC_BOXEDWINE_BUILD to a headless Boxedwine build, until both are on npm';

async function published(names) {
  const out = join(CACHE, 'tarballs');
  await mkdir(out, { recursive: true });
  const got = [];
  for (const name of names) {
    const packed = await run('npm', ['pack', name, '--pack-destination', out], {
      cwd: out,
      maxBuffer: 16 * 1024 * 1024,
    }).catch((error) => {
      if (env.CI) throw error;
      return null;
    });
    if (!packed) return null;
    got.push(join(out, packed.stdout.trim().split('\n').at(-1)));
  }
  return got;
}

export async function enginePins() {
  const { dependencies } = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  return ENGINE_PACKAGES.map((name) => `${name}@${dependencies[name]}`);
}

export async function boxedwineTarballs() {
  const given = env.SLICC_TARBALLS;
  if (given) {
    const names = await readdir(given);
    const pick = (prefix) => names.find((name) => name.startsWith(prefix));
    const engine = pick('ai-ecoverse-wasm-boxedwine-');
    const image = pick('ai-ecoverse-boxedwine-fs-');
    if (engine && image) return [join(given, engine), join(given, image)];
  }
  const build = env.SLICC_BOXEDWINE_BUILD;
  if (!build) return published(await enginePins());
  const zip = join(CACHE, WINE_FS.path);
  await download(WINE_FS, zip);
  return [
    await fakePackage(
      '@ai-ecoverse/wasm-boxedwine',
      '0.0.0-dev',
      ENGINE_FILES.map((file) => [`engine/${file}`, join(build, file)]),
      { boxedwine: { engine: 'engine/' } }
    ),
    await fakePackage('@ai-ecoverse/boxedwine-fs', '0.0.0-dev', [[`fs/${WINE_FS.path}`, zip]], {
      boxedwine: { zip: `fs/${WINE_FS.path}`, version: 48 },
    }),
  ];
}

export async function ownTarball() {
  await run(process.execPath, [join(ROOT, 'scripts/build.mjs')]);
  return packed(ROOT, join(CACHE, 'tarballs'));
}

export async function extract(tarball, into) {
  await mkdir(into, { recursive: true });
  await run('tar', ['-xzf', tarball, '-C', into, '--strip-components=1']);
  const manifest = JSON.parse(await readFile(join(into, 'package.json'), 'utf8'));
  return { name: manifest.name, version: manifest.version, dir: into, manifest };
}
