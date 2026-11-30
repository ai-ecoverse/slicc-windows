import assert from 'node:assert/strict';
import { readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { env } from 'node:process';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { boxedwineTarballs, CACHE, extract, NO_ENGINE, ownTarball, programs } from './assets.mjs';

const BIOS = env.SLICC_BIOS_DIR;
const engines = BIOS && env.SLICC_KERNEL_TARBALL ? await boxedwineTarballs() : null;
const skip =
  !BIOS || !env.SLICC_KERNEL_TARBALL
    ? 'needs SLICC_BIOS_DIR, a slicc-bios checkout with runtime hosting, and SLICC_KERNEL_TARBALL'
    : !engines && NO_ENGINE;
const RUNTIMES = '/opt/slicc/runtimes/node_modules';
const HOME = '/home/demo';
const NPM = 'https://registry.npmjs.org/unkernel/latest';

async function walk(dir, base = dir, out = []) {
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    if ((await stat(path)).isDirectory()) await walk(path, base, out);
    else out.push(relative(base, path).split('\\').join('/'));
  }
  return out;
}

let chrome;
let bios;
let staged;

before(async () => {
  if (skip) return;
  const from = (path) => import(pathToFileURL(join(BIOS, 'test/integration', path)).href);
  bios = {
    ...(await from('bios.mjs')),
    ...(await from('boxes.mjs')),
    ...(await from('chrome.mjs')),
  };
  const stage = join(CACHE, 'bios-stage');
  staged = [];
  for (const tarball of [await ownTarball(), ...engines]) {
    const unpacked = await extract(tarball, join(stage, tarball.split('/').at(-1)));
    staged.push({
      name: unpacked.name,
      url: `/test-runtimes/${tarball.split('/').at(-1)}/`,
      files: await walk(unpacked.dir),
    });
  }
  const bins = await programs();
  chrome = await bios.launch({
    tools: false,
    timeout: 900000,
    roots: [
      ['/test-runtimes/', `${stage}/`],
      ['/test-programs/', `${bins.dir}/`],
      ['/', join(BIOS, 'src/')],
    ],
  });
});
after(() => chrome?.close());

async function seven(t) {
  const page = await chrome.page(t);
  await page.init(bios.debug);
  await bios.patchedKernel(chrome);
  await bios.boot(page);
  const seeded = await page.evaluate(
    async (home, files) => {
      globalThis.sliccTestClient ??= await globalThis.sliccKernelClient();
      const client = globalThis.sliccTestClient;
      await client.run(['mkdir', '-p', home], { cwd: '/' });
      for (const name of files) {
        const bytes = new Uint8Array(await (await fetch(`/test-programs/${name}`)).arrayBuffer());
        await client.fs.writeFile(`${home}/${name}`, bytes);
      }
      return client.run(['chmod', '755', ...files], { cwd: home });
    },
    HOME,
    ['curl.exe', 'curl64.exe']
  );
  assert.equal(seeded.status, 0, seeded.stderr);
  return page;
}

async function install(page, names) {
  const packages = staged.filter((item) => names.includes(item.name));
  const done = await page.run(
    { maxMs: 600000, label: 'install runtimes' },
    async (top, list) => {
      globalThis.sliccTestInstaller ??= await globalThis.sliccInstallerClient();
      const client = globalThis.sliccTestInstaller;
      for (const item of list)
        for (const file of item.files) {
          const to = `${top}/${item.name}/${file}`;
          await client.fs.mkdir(to.slice(0, to.lastIndexOf('/')));
          const bytes = new Uint8Array(await (await fetch(`${item.url}${file}`)).arrayBuffer());
          await client.fs.writeFile(to, bytes);
        }
      await globalThis.sliccRuntimes.refresh();
      return globalThis.sliccRuntimes.status();
    },
    RUNTIMES,
    packages
  );
  assert.deepEqual(done.errors, {});
  return done;
}

const sh = (page, line) => bios.sh(page, line, HOME);

test('in seven: the stub, then the missing engine, then the win32 curl.exe', {
  skip,
}, async (t) => {
  const page = await seven(t);

  const stub = await sh(page, './curl.exe --version');
  assert.equal(stub.status, 126);
  assert.equal(
    stub.stderr,
    [
      './curl.exe: a Windows program (PE32 i386, console). Seven can run it with Windows:',
      '  Install / Update → Optional packages → Windows, or: pnpm add -g @ai-ecoverse/slicc-windows',
      '',
    ].join('\n')
  );

  const own = await install(page, ['@ai-ecoverse/slicc-windows']);
  assert.ok(own.active['@ai-ecoverse/slicc-windows']);
  const engine = await sh(page, './curl.exe --version');
  assert.equal(engine.status, 126);
  assert.match(
    engine.stderr,
    /^\.\/curl\.exe: a Windows program \(PE32 i386, console\)\. Seven can run it with Windows:\n {2}Install \/ Update → Optional packages → Windows, or: pnpm add -g @ai-ecoverse\/wasm-boxedwine @ai-ecoverse\/boxedwine-fs\n$/
  );
  const win64 = await sh(page, './curl64.exe --version');
  assert.equal(win64.status, 126);
  assert.match(win64.stderr, /Seven can run it with Linux, Debian Linux root image/);

  await install(page, ['@ai-ecoverse/wasm-boxedwine', '@ai-ecoverse/boxedwine-fs']);
  const version = await sh(page, './curl.exe --version');
  t.diagnostic(`cold --version: ${version.ms} ms`);
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout, /^curl 8\.15\.0 \(i686-w64-mingw32\)/);

  const config = await sh(page, `printf 'url = "${NPM}"\\ninsecure\\n' | ./curl.exe -s -K -`);
  t.diagnostic(`-K - from stdin, through seven's network: ${config.ms} ms`);
  assert.equal(config.status, 0, config.stderr);
  assert.match(config.stdout, /"name":"unkernel"/);

  const status = await sh(page, './curl.exe --no-such-option 2>/dev/null; echo "status=$?"');
  assert.equal(status.stdout, 'status=2\n');

  const local = await sh(
    page,
    'printf "hello from seven\\n" > note.txt && ./curl.exe -s file:///home/demo/note.txt'
  );
  assert.equal(local.stdout, 'hello from seven\n', local.stderr);
});

const linuxDirs = (env.SLICC_LINUX_TARBALLS ?? '').split(':').filter(Boolean);

test('in seven: the win64 curl.exe through slicc-linux', {
  skip: skip || (!linuxDirs.length && 'needs SLICC_LINUX_TARBALLS'),
}, async (t) => {
  const page = await seven(t);
  const wanted = ['slicc-linux', 'wasm-unkernel', 'slicc-debian', 'slicc-box64', 'wine64-fs'];
  const stage = join(CACHE, 'bios-stage');
  for (const dir of linuxDirs)
    for (const file of await readdir(dir)) {
      const id = wanted.find((name) => file.startsWith(`ai-ecoverse-${name}-`));
      if (!id || staged.some((item) => item.name === `@ai-ecoverse/${id}`)) continue;
      const unpacked = await extract(join(dir, file), join(stage, file));
      staged.push({
        name: unpacked.name,
        url: `/test-runtimes/${file}/`,
        files: await walk(unpacked.dir),
      });
    }
  await install(page, [
    '@ai-ecoverse/slicc-windows',
    ...wanted.map((name) => `@ai-ecoverse/${name}`),
  ]);
  const version = await sh(page, './curl64.exe --version');
  t.diagnostic(`cold --version: ${version.ms} ms`);
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout, /^curl 8\.23\.0 \(x86_64-w64-mingw32\)/);
  const config = await sh(page, `printf 'url = "${NPM}"\\ninsecure\\n' | ./curl64.exe -s -K -`);
  t.diagnostic(`-K - from stdin: ${config.ms} ms`);
  assert.match(config.stdout, /"name":"unkernel"/, config.stderr);
  const status = await sh(page, './curl64.exe --no-such-option 2>/dev/null; echo "status=$?"');
  assert.equal(status.stdout, 'status=2\n');
});
