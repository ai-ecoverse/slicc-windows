import { tunnel } from '/runtime/network.mjs';

const RUNTIMES = '/opt/slicc/runtimes/node_modules';
const encoder = new TextEncoder();

async function dirOf(root, path, create = true) {
  let dir = root;
  for (const name of path.split('/').filter(Boolean))
    dir = await dir.getDirectoryHandle(name, { create });
  return dir;
}

async function writeOpfs(root, path, body) {
  const names = path.split('/').filter(Boolean);
  const dir = await dirOf(root, names.slice(0, -1).join('/'));
  const handle = await dir.getFileHandle(names.at(-1), { create: true });
  const writable = await handle.createWritable();
  if (body instanceof ReadableStream) await body.pipeTo(writable);
  else {
    await writable.write(body);
    await writable.close();
  }
}

async function install(root, { url, opfs, files }) {
  for (const file of files) {
    const response = await fetch(`${url}${file}`);
    if (!response.ok) throw new Error(`${url}${file}: HTTP ${response.status}`);
    await writeOpfs(root, `${opfs}${file}`, response.body);
  }
}

export const FIXTURE_HOST = 'fixture.test';

function fixtures(transport) {
  return {
    ...transport,
    fetch: (request) => {
      const url = new URL(request.url);
      if (url.hostname !== FIXTURE_HOST) return transport.fetch(request);
      return transport.fetch({ ...request, url: `${location.origin}${url.pathname}${url.search}` });
    },
  };
}

async function wipe(root) {
  for await (const [name] of root.entries())
    await root.removeEntry(name, { recursive: true }).catch(() => {});
}

const SCRIPT = /\.(m?js|json)$/;

function hostFor({ kernel, client, root, installed, log, ranges }) {
  return {
    kernel: async () => client,
    root,
    files: (pkg, path) => {
      const rel = String(path).replace(/^\.\//, '');
      const origin = SCRIPT.test(rel) ? location.href : ranges;
      return new URL(`${RUNTIMES}/${pkg}/${rel}`, origin).href;
    },
    network: {
      dial: async (host, port) => tunnel(await kernel.dial({ port: 3128 }), host, port),
    },
    serveFacade: (name, hook) => client.serveFacade(name, hook),
    storage: localStorage,
    log,
    runtimes: async () =>
      installed.map(({ name, version, manifest }) => ({
        name,
        version,
        dir: `${RUNTIMES}/${name}`,
        runtime: manifest.slicc?.runtime,
        rootfs: manifest.slicc?.rootfs,
        layer: manifest.slicc?.layer,
      })),
  };
}

async function boot(plan) {
  const root = await navigator.storage.getDirectory();
  await wipe(root);
  for (const item of plan.modules) await install(root, item);
  for (const item of plan.runtimes) await install(root, item);
  const { createKernel, attachKernel, fetchTransport } = await import(plan.kernel);
  const { guestTransport } = await import('/runtime/network.mjs');
  const logs = [];
  const log = (line) => {
    logs.push(line);
    console.warn(line);
  };
  const kernel = await createKernel({
    root,
    users: plan.users ? 'enforce' : 'off',
    network: { transport: guestTransport(fixtures(fetchTransport())) },
    facades: { windows: { port: 7402 }, linux: { port: 7401 }, darwin: { port: 7403 } },
    commands: { append: [RUNTIMES] },
  });
  for (const user of plan.users ?? []) await kernel.users.add(user);
  const client = await attachKernel(await kernel.connect());
  const host = hostFor({
    kernel,
    client,
    root,
    installed: plan.runtimes,
    log,
    ranges: plan.ranges,
  });
  const active = {};
  for (const item of plan.runtimes) {
    const page = item.manifest.slicc?.runtime?.page;
    if (!page || plan.activate === false) continue;
    const module = await import(`${host.files(item.name, page)}?v=${item.version}`);
    active[item.name] = await module.activate(host);
  }
  const sh = async (script, { cwd = '/home/demo', stdin, user } = {}) => {
    const began = performance.now();
    const done = await kernel.run(['bash', '-c', script], {
      cwd,
      ...(stdin === undefined ? {} : { stdin }),
      ...(user === undefined ? {} : { user }),
    });
    return { ...done, ms: Math.round(performance.now() - began) };
  };
  const seed = async (from, to) => {
    const response = await fetch(from);
    const bytes = new Uint8Array(await response.arrayBuffer());
    await client.fs.writeFile(to, bytes);
    await client.chmod?.(to, 0o755).catch?.(() => {});
    return bytes.length;
  };
  const write = async (to, bytes, mode = 0o755) => {
    await client.fs.writeFile(to, Uint8Array.from(bytes));
    await client.chmod?.(to, mode);
  };
  globalThis.harness = { kernel, client, host, active, logs, sh, seed, write, encoder };
  return Object.keys(active);
}

globalThis.bootHarness = (plan) =>
  boot(plan).then(
    (active) => ({ ok: true, active }),
    (error) => ({ ok: false, error: `${error?.message ?? error}\n${error?.stack ?? ''}` })
  );
document.title = 'harness';
