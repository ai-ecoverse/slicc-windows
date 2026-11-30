export const WINE = '/opt/wine/bin/wine';
export const GUEST_HOME = '/home/username';
export const BASE_ENV = Object.freeze({
  HOME: GUEST_HOME,
  USER: 'username',
  LOGNAME: 'username',
  PATH: '/bin:/usr/bin:/usr/local/bin:/opt/wine/bin',
  WINEDEBUG: '-all',
  WINELOADERNOEXEC: '1',
  WINEDLLOVERRIDES: 'winemenubuilder.exe=d',
  LANG: 'en_US.UTF-8',
  LC_ALL: 'en_US.UTF-8',
  DISPLAY: ':0',
  SLICC_WINDOWS: '1',
});
export const DROPPED = new Set([
  'PATH',
  'HOME',
  'PWD',
  'OLDPWD',
  'SHELL',
  'TMPDIR',
  'USER',
  'LOGNAME',
  'DISPLAY',
  'PNPM_HOME',
  'LD_LIBRARY_PATH',
  'LD_PRELOAD',
]);
export const SIGNALS = Object.freeze({
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGKILL: 9,
  SIGUSR1: 10,
  SIGUSR2: 12,
  SIGTERM: 15,
});
export const WINDOW = 1024 * 1024;

const stampKey = ({ size, mtime }) => `${size}:${mtime}`;

export function guestEnv(env) {
  const out = { ...BASE_ENV };
  for (const [name, value] of Object.entries(env ?? {})) {
    if (typeof value !== 'string' || DROPPED.has(name) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
      continue;
    if (/^(WINE|SLICC_)/.test(name) || /_proxy$/i.test(name)) continue;
    out[name] = value;
  }
  return Object.entries(out).map(([name, value]) => `${name}=${value}`);
}

export function guestArgv(file, args) {
  return [WINE, file, ...args.map(String)];
}

export function exitOf({ code, signal }) {
  return signal ? { signal } : { code: code & 255 };
}

async function pumpRemote(entry, handle, open, post) {
  const source = entry.conn.readable.getReader();
  try {
    for (;;) {
      while (entry.unacked > WINDOW && open.has(handle))
        await new Promise((resolve) => {
          entry.wake = resolve;
        });
      const { done, value } = await source.read();
      if (done || !open.has(handle)) break;
      entry.unacked += value.length;
      const copy = value.slice();
      post({ type: 'net', op: 'data', handle, bytes: copy.buffer }, [copy.buffer]);
    }
    if (open.has(handle)) post({ type: 'net', op: 'end', handle });
  } catch (error) {
    if (open.has(handle)) post({ type: 'net', op: 'error', handle, message: error.message });
  }
}

export function netBridge(network, post, log = () => {}) {
  const open = new Map();
  async function dial({ handle, host, port }) {
    const entry = { writes: Promise.resolve(), unacked: 0, wake: null };
    open.set(handle, entry);
    try {
      entry.conn = await network.dial(host, port);
    } catch (error) {
      log(`dial ${host}:${port}: ${error.message}`);
      open.delete(handle);
      return post({ type: 'net', op: 'error', handle, message: error.message });
    }
    if (!open.has(handle)) return entry.conn.close();
    entry.writer = entry.conn.writable.getWriter();
    post({ type: 'net', op: 'connected', handle });
    void pumpRemote(entry, handle, open, post);
  }
  const ops = {
    ack(entry, { n }) {
      entry.unacked = Math.max(0, entry.unacked - n);
      entry.wake?.();
    },
    data(entry, { handle, bytes }) {
      const data = new Uint8Array(bytes);
      entry.writes = entry.writes
        .then(() => entry.writer?.write(data))
        .then(() => post({ type: 'net', op: 'sent', handle, n: data.length }))
        .catch(() => {});
    },
    end(entry) {
      entry.writes = entry.writes.then(() => entry.writer?.close()).catch(() => {});
    },
    close(entry, { handle }) {
      open.delete(handle);
      entry.wake?.();
      entry.conn?.close();
    },
  };
  return {
    open,
    handle(message) {
      if (message.op === 'open') return dial(message);
      const entry = open.get(message.handle);
      if (entry) ops[message.op]?.(entry, message);
    },
    close() {
      for (const [handle, entry] of open) ops.close(entry, { handle });
    },
  };
}

export function createBox32({
  engine,
  glue = async () => undefined,
  zip,
  network,
  worker,
  log = () => {},
  now = () => performance.now(),
}) {
  let started = null;
  let nextId = 1;
  const info = { state: 'off', bootMs: null, engineMs: null, prefixMs: null, runs: 0 };
  const staged = new Map();
  const runs = new Map();
  const filed = new Map();
  let nextToken = 1;
  let bridge = null;
  let port = null;

  function post(message, transfer = []) {
    port.postMessage(message, transfer);
  }

  function dispatch({ data }) {
    if (data.type === 'log') return log(data.line);
    if (data.type === 'net') return bridge.handle(data);
    if (data.type === 'filed') {
      const done = filed.get(data.token);
      filed.delete(data.token);
      return done?.(data);
    }
    if (data.type === 'ready' || data.type === 'failed') return port.booted?.(data);
    const run = runs.get(data.id);
    if (!run) return;
    if (data.type === 'started') return run.started(data);
    if (data.type === 'stdout') return run.stdio.stdout?.(new Uint8Array(data.bytes));
    if (data.type === 'stderr') return run.stdio.stderr?.(new Uint8Array(data.bytes));
    if (data.type === 'exit' || data.type === 'error') {
      runs.delete(data.id);
      return run.ended(data);
    }
  }

  function guest(argv, { cwd = GUEST_HOME, env = {}, stdio = {} } = {}) {
    const id = nextId++;
    const run = { stdio };
    const begun = new Promise((resolve) => {
      run.started = resolve;
    });
    const done = new Promise((resolve) => {
      run.ended = resolve;
    });
    runs.set(id, run);
    post({ type: 'spawn', id, argv, cwd, env: guestEnv(env) });
    return { id, begun, done };
  }

  async function boot() {
    const began = now();
    info.state = 'booting';
    const [file, script] = await Promise.all([zip(), glue()]);
    port = worker();
    bridge = netBridge(network, post, log);
    port.onmessage = dispatch;
    port.onerror = (event) =>
      port.booted?.({ type: 'failed', message: event?.message ?? 'the worker failed' });
    const ready = await new Promise((resolve) => {
      port.booted = resolve;
      post({ type: 'boot', engine, zip: file, glue: script });
    });
    if (ready.type !== 'ready') throw new Error(ready.message ?? 'Boxedwine failed to boot');
    info.engineMs = Math.round(now() - began);
    const warmed = await guest([WINE, 'cmd', '/c', 'exit 0']).done;
    if (warmed.type === 'error') throw new Error(warmed.message);
    info.prefixMs = warmed.ms;
    info.state = 'ready';
    info.bootMs = Math.round(now() - began);
  }

  function start() {
    started ??= boot().catch((error) => {
      started = null;
      info.state = 'failed';
      info.error = error?.message ?? String(error);
      log(`boot failed: ${info.error}`);
      bridge?.close();
      port?.terminate?.();
      throw error;
    });
    return started;
  }

  async function stage(files) {
    if (!files?.stamps?.length) return;
    const need = files.stamps.filter((stamp) => staged.get(stamp.path) !== stampKey(stamp));
    if (!need.length) return;
    const got = await files.read(need.map((stamp) => stamp.path));
    const token = nextToken++;
    const answer = await new Promise((resolve) => {
      filed.set(token, resolve);
      post({
        type: 'files',
        token,
        files: got.map(({ path, data }) => ({ path, data: data.slice().buffer })),
      });
    });
    const failed = (path) => answer.failed?.find((line) => line.startsWith(`${path} `));
    for (const stamp of need) if (!failed(stamp.path)) staged.set(stamp.path, stampKey(stamp));
    const program = failed(files.stamps[0].path);
    if (program)
      throw new Error(`can't copy ${program} into the Windows box; run it from another directory`);
  }

  async function pumpInput(id, stdin) {
    if (stdin) {
      for await (const chunk of stdin) {
        if (!runs.has(id)) return;
        const copy = chunk.slice();
        post({ type: 'stdin', id, bytes: copy.buffer }, [copy.buffer]);
      }
    }
    if (runs.has(id)) post({ type: 'eof', id });
  }

  function run({ argv, cwd = '/', env = {}, stdio = {}, signal, files } = {}) {
    let child = null;
    let killed = null;
    const kill = (name = 'SIGTERM') => {
      killed = name;
      if (child) post({ type: 'kill', id: child.id, signal: SIGNALS[name] ?? 15 });
    };
    const promise = (async () => {
      const asked = now();
      await start();
      await stage(files);
      const spawned = now();
      const [file, ...args] = argv;
      child = guest(guestArgv(file, args), { cwd, env, stdio });
      const begun = await Promise.race([child.begun, child.done]);
      if (begun.type === 'error') throw new Error(begun.message);
      info.runs++;
      stdio.started?.({ pid: begun.pid });
      if (killed) kill(killed);
      signal?.addEventListener?.('abort', () => kill('SIGHUP'), { once: true });
      void pumpInput(child.id, stdio.stdin);
      const end = await child.done;
      if (end.type === 'error') throw new Error(end.message);
      for (const changed of end.changed ?? []) {
        staged.delete(changed.path);
        await files?.write?.(changed.path, new Uint8Array(changed.data));
      }
      return { ...exitOf(end), ms: end.ms, stagedMs: Math.round(spawned - asked) };
    })();
    promise.kill = kill;
    return promise;
  }

  function stop() {
    started = null;
    info.state = 'off';
    bridge?.close();
    port?.terminate?.();
    port = null;
    staged.clear();
    for (const [token, done] of filed) {
      filed.delete(token);
      done({ failed: [] });
    }
    for (const [id, run] of runs) {
      runs.delete(id);
      run.ended({ type: 'error', message: 'the Windows box stopped' });
    }
  }

  return { info, start, run, stop, staged };
}
