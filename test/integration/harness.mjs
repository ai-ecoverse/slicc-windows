import { readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { env } from 'node:process';
import { launch } from '@ai-ecoverse/slicc-shared-web/harness';
import { boxedwineTarballs, CACHE, extract, ownTarball, programs, ROOT } from './assets.mjs';
import { rangeServer } from './ranges.mjs';

env.SLICC_CDP_PORTS ??= '9380-9389';

export const RUNTIMES = '/opt/slicc/runtimes/node_modules';
export const HOME = '/home/demo';

async function walk(dir, base = dir, out = []) {
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    if ((await stat(path)).isDirectory()) await walk(path, base, out);
    else out.push(relative(base, path).split('\\').join('/'));
  }
  return out;
}

async function served(name, dir, prefix) {
  return { name, dir, url: `${prefix}${name}/`, opfs: `${prefix}${name}/`, files: await walk(dir) };
}

export async function kernelDir() {
  const tarball = env.SLICC_KERNEL_TARBALL;
  if (!tarball) return join(ROOT, 'node_modules/@ai-ecoverse/slicc-kernel');
  const { dir } = await extract(tarball, join(CACHE, 'kernel'));
  return dir;
}

export async function packages({ tarballs = [], engines = true } = {}) {
  const found = engines ? await boxedwineTarballs() : [];
  if (!found) return null;
  const list = [await ownTarball(), ...found, ...tarballs];
  const out = [];
  for (const tarball of list) {
    const name = tarball
      .split('/')
      .at(-1)
      .replace(/\.tgz$/, '');
    const unpacked = await extract(tarball, join(CACHE, 'unpacked', name));
    out.push(unpacked);
  }
  return out;
}

export async function harness({ runtimes, timeout = 900000 } = {}) {
  const kernel = await kernelDir();
  const bins = await programs();
  const modules = [];
  for (const name of ['@ai-ecoverse/wasm-bash', '@ai-ecoverse/wasm-coreutils'])
    modules.push(await served(name, join(ROOT, 'node_modules', name), '/node_modules/'));
  const staged = [];
  for (const item of runtimes)
    staged.push({ ...(await served(item.name, item.dir, `${RUNTIMES}/`)), ...item });
  const roots = [
    ...staged.map((item) => [`${RUNTIMES}/${item.name}/`, `${item.dir}/`]),
    ['/kernel/', `${kernel}/`],
    ['/runtime/', join(ROOT, 'node_modules/@ai-ecoverse/slicc-runtime/src/')],
    ['/node_modules/', join(ROOT, 'node_modules/')],
    ['/programs/', `${bins.dir}/`],
    ['/fixtures/', join(ROOT, 'test/integration/fixtures/')],
    ['/', join(ROOT, 'test/integration/host/')],
  ];
  const ranges = await rangeServer(
    staged.map((item) => [`${RUNTIMES}/${item.name}/`, `${item.dir}/`])
  );
  const chrome = await launch({ roots, isolated: true, coverage: [], persistent: true, timeout });
  const plan = (options = {}) => ({
    kernel: '/kernel/dist/index.js',
    modules: modules.map(({ name, url, opfs, files }) => ({ name, url, opfs, files })),
    runtimes: staged
      .filter((item) => !options.without?.includes(item.name))
      .map(({ name, version, url, opfs, files, manifest }) => ({
        name,
        version,
        url,
        opfs,
        files,
        manifest,
      })),
    activate: options.activate,
    users: options.users,
    ranges: ranges.origin,
  });
  async function page(t, options = {}) {
    const tab = await chrome.page(t);
    await tab.goto('/index.html');
    const boot = async () => {
      const booted = await tab.run(
        { maxMs: 600000, label: 'boot harness' },
        (given) => globalThis.bootHarness(given),
        plan(options)
      );
      if (!booted.ok) throw new Error(booted.error);
      return booted;
    };
    const booted = await boot();
    const reload = async () => {
      await tab.reload();
      return boot();
    };
    const sh = (script, opts = {}) =>
      tab.run(
        { maxMs: opts.maxMs ?? 1200000, label: script },
        (s, o) => globalThis.harness.sh(s, o),
        script,
        opts
      );
    const seed = (from, to) => tab.evaluate((f, d) => globalThis.harness.seed(f, d), from, to);
    const write = (to, bytes) =>
      tab.evaluate((d, b) => globalThis.harness.write(d, b), to, [...bytes]);
    return { tab, sh, seed, write, reload, active: booted.active };
  }
  return {
    chrome,
    page,
    close: async () => {
      await chrome.close();
      await ranges.close();
    },
  };
}
