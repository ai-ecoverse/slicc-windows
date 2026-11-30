import { explain, PACKAGES, WIN64 } from '@ai-ecoverse/slicc-runtime/explain';
import { Refusal } from '@ai-ecoverse/slicc-runtime/page';
import { createBox32 } from './box32.mjs';
import { createBox64 } from './box64.mjs';

export const ENGINE = '@ai-ecoverse/wasm-boxedwine';
export const IMAGE = '@ai-ecoverse/boxedwine-fs';
export const LINUX = '@ai-ecoverse/slicc-linux';
export const GLUE = 'boxedwine.js';
export const DEFAULTS = Object.freeze({
  engine: 'engine/',
  zip: 'fs/TinyCore15Wine11.0-web.zip',
});

const rel = (path) => String(path).replace(/^\.\//, '');

export async function opfsFile(root, path) {
  const names = path.split('/').filter(Boolean).map(decodeURIComponent);
  let dir = root;
  for (const name of names.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
  return (await dir.getFileHandle(names.at(-1))).getFile();
}

export function packages(host, fetcher = (url) => fetch(url)) {
  const known = new Map();
  return async (name) => {
    if (!known.has(name))
      known.set(
        name,
        fetcher(host.files(name, 'package.json'))
          .then(async (response) => (response.ok ? response.json() : null))
          .catch(() => null)
          .then((manifest) => {
            if (!manifest) known.delete(name);
            return manifest;
          })
      );
    return known.get(name);
  };
}

export async function blobOf(host, name, path, fetcher = (url) => fetch(url)) {
  const url = new URL(host.files(name, path), globalThis.location?.href);
  const file = await opfsFile(host.root, url.pathname).catch(() => null);
  if (file) return file;
  const response = await fetcher(url.href);
  if (!response.ok) throw new Error(`${name}/${path}: HTTP ${response.status}`);
  return new File([await response.blob()], path.split('/').at(-1));
}

function windowsLabel() {
  return PACKAGES['slicc-windows']?.label ?? 'Windows';
}

export function engineRefusal(argv0, info, absent) {
  return new Refusal(
    explain({
      argv0,
      info,
      needs: [{ package: absent.join(' '), label: windowsLabel() }],
      installed: () => false,
    })
  );
}

export function createWindows(
  host,
  {
    fetcher = (url) => fetch(url),
    worker = () => new Worker(new URL('./worker.js', import.meta.url)),
    load = (url) => import(url),
    now = () => performance.now(),
  } = {}
) {
  const log = (line) => host.log?.(line);
  const manifest = packages(host, fetcher);

  async function engine32(argv0, info) {
    const [engine, image] = await Promise.all([manifest(ENGINE), manifest(IMAGE)]);
    const absent = [engine ? null : ENGINE, image ? null : IMAGE].filter(Boolean);
    if (absent.length) throw engineRefusal(argv0, info, absent);
    const dir = rel(engine.slicc?.boxedwine?.engine ?? DEFAULTS.engine).replace(/\/?$/, '/');
    const glue = `${dir}${GLUE}`;
    return {
      engine: new URL('.', new URL(host.files(ENGINE, glue), globalThis.location?.href)).href,
      glue,
      zip: rel(image.slicc?.boxedwine?.zip ?? DEFAULTS.zip),
    };
  }

  const boxes32 = new Map();
  async function first32(argv0, info, stamp) {
    const found = await engine32(argv0, info);
    const uid = Number.isInteger(stamp?.uid) ? stamp.uid : -1;
    if (boxes32.has(uid)) return boxes32.get(uid);
    const box32 = createBox32({
      engine: found.engine,
      glue: () => blobOf(host, ENGINE, found.glue, fetcher),
      zip: () => blobOf(host, IMAGE, found.zip, fetcher),
      network: host.network,
      worker,
      log: (line) => log(`[win32 uid ${uid}] ${line}`),
      now,
    });
    boxes32.set(uid, box32);
    return box32;
  }

  async function installed(names) {
    const out = new Set(['@ai-ecoverse/slicc-windows']);
    await Promise.all(
      names.map(async (name) => {
        if (await manifest(name)) out.add(name);
      })
    );
    return out;
  }

  async function need64(argv0, info) {
    const names = WIN64.map((need) => PACKAGES[need]?.package ?? need);
    const have = await installed(names);
    const text = explain({ argv0, info, needs: WIN64, installed: [...have] });
    if (text) throw new Refusal(text);
  }

  let linuxModule = null;
  async function guest(options) {
    linuxModule ??= (async () => {
      const own = await manifest(LINUX);
      const page = own?.slicc?.runtime?.page;
      if (!page) throw new Refusal(explain({ needs: WIN64, installed: [] }));
      if (typeof host.module === 'function') return host.module(LINUX);
      const url = new URL(host.files(LINUX, rel(page)), globalThis.location?.href);
      if (own.version) url.searchParams.set('v', own.version);
      return load(url.href);
    })().catch((error) => {
      linuxModule = null;
      throw error;
    });
    const module = await linuxModule;
    return module.guest(options);
  }

  const box64 = createBox64({ guest, log: (line) => log(`[win64] ${line}`), now });

  function refused(argv0, info) {
    return (error) => {
      if (error?.missing)
        throw new Refusal(explain({ argv0, info, needs: [error.missing], installed: [] }));
      if (error?.code === 126 && !(error instanceof Refusal)) throw new Refusal(error.message);
      throw error;
    };
  }

  async function run(request) {
    const info = request.info ?? {};
    const argv0 = request.argv0 ?? request.file;
    const options = {
      argv: [request.file, ...(request.args ?? [])],
      cwd: request.cwd ?? '/',
      env: request.env ?? {},
      stdio: {
        stdin: request.stdin,
        stdout: request.stdout,
        stderr: request.stderr,
        started: request.started,
      },
      signal: request.signal,
      files: request.files,
      stamp: request.stamp,
    };
    const x64 = info.machine === 'x86_64';
    if (x64) await need64(argv0, info);
    const box = x64 ? box64 : await first32(argv0, info, request.stamp);
    const running = box.run(options);
    request.on?.('signal', (name) => running.kill(name));
    return x64 ? running.catch(refused(argv0, info)) : running;
  }

  return {
    run,
    stop: () => {
      for (const box of boxes32.values()) box.stop();
      boxes32.clear();
    },
    info: () => ({
      win32: Object.fromEntries([...boxes32].map(([uid, box]) => [uid, box.info])),
      win64: box64.info,
    }),
    box64,
    boxes32,
  };
}
