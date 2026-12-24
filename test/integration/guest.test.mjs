import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWindows, LINUX } from '../../src/page/windows.mjs';

const STAMPS = [
  { uid: 0, user: 'root' },
  { uid: 1000, user: 'cone' },
  { uid: 1001, user: 'scoop-site' },
];

function guestOf(asked, version) {
  const boxes = new Map();
  return async ({ stamp, ...options }) => {
    asked.push({ version, uid: stamp.uid, ...options });
    if (!boxes.has(stamp.uid)) boxes.set(stamp.uid, { ran: [] });
    const vm = boxes.get(stamp.uid);
    const done = { exitCode: 0, stdout: '', stderr: '' };
    return {
      vm,
      layers: { wine64: '/wine' },
      data: null,
      user: ({ uid }) => {
        assert.equal(uid, stamp.uid);
        return uid === 0 ? 'root' : 'user';
      },
      path: (path) => path,
      env: (env) => env,
      exec: async () => done,
      async spawn(_file, args, { background }) {
        const server = args[0].endsWith('wineserver');
        assert.equal(background, server ? true : undefined);
        if (!server) vm.ran.push(args);
        return {
          pid: 1,
          stdin: new WritableStream(),
          ended: server
            ? new Promise(() => {})
            : Promise.resolve({ type: 'exit', code: stamp.uid % 7 }),
        };
      },
    };
  };
}

test('a 64-bit program asks slicc-linux for the box of the user who started it', async () => {
  const asked = [];
  let version = 1;
  const modules = { 1: { guest: guestOf(asked, 1) }, 2: { guest: guestOf(asked, 2) } };
  const manifest = {
    name: LINUX,
    version: '1.0.0',
    slicc: { runtime: { page: './dist/page.js' } },
  };
  const windows = createWindows(
    {
      files: (pkg, path) => `http://host.test/${pkg}/${path}`,
      module: async (pkg) => {
        assert.equal(pkg, LINUX);
        return modules[version];
      },
    },
    { fetcher: async () => Response.json(manifest) }
  );
  const run = (stamp) =>
    windows.run({ file: '/a.exe', args: [], info: { machine: 'x86_64' }, stamp });
  for (const stamp of STAMPS) assert.equal((await run(stamp)).code, stamp.uid % 7);
  version = 2;
  await run(STAMPS[2]);
  const options = { distro: 'debian', box64: true, layers: ['wine64'] };
  const wanted = [...STAMPS.map(({ uid }) => [1, uid]), [2, 1001]];
  assert.deepEqual(
    asked,
    wanted.flatMap(([version, uid]) => Array(2).fill({ version, uid, ...options }))
  );
});
