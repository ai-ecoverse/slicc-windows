export const WINE64_ENV = Object.freeze({
  WINEDEBUG: '-all',
  WINEDLLOVERRIDES: 'mscoree,mshtml=;winemenubuilder.exe=d',
  BOX64_LOG: '0',
  BOX64_NOBANNER: '1',
  SLICC_WINDOWS: '1',
});
export const GUEST = Object.freeze({ distro: 'debian', box64: true, layers: ['wine64'] });
export const VOLATILE = '/var/lib/slicc-windows';

export const baseOf = (linux) => (linux.data ? `${linux.data}/windows` : VOLATILE);
export const prefixOf = (base, user) => `${base}/prefix-${user}`;

export function setupScript(base) {
  return [
    'set -e',
    'for u in 0 $(id -u user 2>/dev/null); do',
    '  d=/tmp/.wine-$u',
    '  mkdir -p "$d"',
    '  grep -qs " $d " /proc/mounts || mount -t tmpfs -o mode=0700,uid=$u tmpfs "$d"',
    'done',
    `mkdir -p ${base}`,
    `chmod 1777 ${base}`,
  ].join('\n');
}

export function wineEnv(prefix) {
  return { ...WINE64_ENV, WINEPREFIX: prefix };
}

export function exitOf(end) {
  if (end?.type === 'exit') return { code: end.code & 255 };
  if (end?.type === 'signal') return { signal: end.signal };
  return { code: 255 };
}

async function drain(stream, write) {
  if (!stream) return;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    await write?.(value);
  }
}

async function feed(child, stdin) {
  const input = child.stdin.getWriter();
  try {
    if (stdin) for await (const chunk of stdin) await input.write(chunk);
  } finally {
    await input.close().catch(() => {});
  }
}

export function missing(name) {
  return Object.assign(new Error(`${name} is not installed`), { missing: name });
}

export function createBox64({ guest, log = () => {}, now = () => performance.now() }) {
  const info = { state: 'off', setupMs: null, prefixMs: {}, cached: {}, runs: 0 };
  const ready = new WeakMap();

  async function setup(linux) {
    const began = now();
    const wine = linux.layers?.wine64;
    if (!wine) throw missing('wine64-fs');
    const base = baseOf(linux);
    const done = await linux.exec('sh', ['-c', setupScript(base)], { user: 'root' });
    if (done.exitCode !== 0)
      throw new Error(`win64 setup failed: ${String(done.stderr || done.stdout).trim()}`);
    info.setupMs = Math.round(now() - began);
    info.state = 'ready';
    info.persistent = Boolean(linux.data);
    return { linux, wine, base, users: new Map() };
  }

  async function server(target, user, env) {
    const child = await target.linux.spawn('box64', [`${target.wine}/bin/wineserver`, '-p', '-f'], {
      user,
      env,
      pty: false,
      background: true,
    });
    void drain(child.stdout).catch(() => {});
    void drain(child.stderr, (bytes) =>
      log(`wineserver: ${new TextDecoder().decode(bytes)}`)
    ).catch(() => {});
    void Promise.resolve(child.ended)
      .catch(() => {})
      .then(() => target.users.delete(user));
    return child;
  }

  async function prefix(target, user) {
    const began = now();
    const path = prefixOf(target.base, user);
    const env = wineEnv(path);
    const made = await target.linux.exec('mkdir', ['-p', path], { user });
    if (made.exitCode !== 0) throw new Error(`win64: ${String(made.stderr).trim()}`);
    const have = await target.linux.exec('test', ['-f', `${path}/system.reg`], { user, env });
    await server(target, user, env);
    info.cached[user] = have.exitCode === 0;
    if (!info.cached[user]) {
      const booted = await target.linux.exec(
        'box64',
        [`${target.wine}/bin/wine`, 'wineboot', '-i'],
        {
          user,
          env,
        }
      );
      if (booted.exitCode !== 0)
        throw new Error(`wineboot: ${String(booted.stderr).trim().slice(-400)}`);
    }
    info.prefixMs[user] = Math.round(now() - began);
    log(`prefix ${path}: ${info.cached[user] ? 'kept' : 'booted'} in ${info.prefixMs[user]} ms`);
    return path;
  }

  async function prepare(user, stamp) {
    const asked = now();
    const linux = await guest({ ...GUEST, stamp });
    info.guestMs ??= Math.round(now() - asked);
    const key = linux.vm ?? linux;
    if (!ready.has(key)) {
      info.state = 'booting';
      ready.set(
        key,
        setup(linux).catch((error) => {
          ready.delete(key);
          info.state = 'failed';
          info.error = error.message;
          throw error;
        })
      );
    }
    const target = await ready.get(key);
    if (!target.users.has(user)) {
      const pending = prefix(target, user).catch((error) => {
        target.users.delete(user);
        throw error;
      });
      target.users.set(user, pending);
    }
    return { target, prefix: await target.users.get(user) };
  }

  function run({ argv, cwd = '/', env = {}, stdio = {}, stamp, signal } = {}) {
    let child = null;
    let killed = null;
    const kill = (name = 'SIGTERM') => {
      killed = name;
      child?.kill(name);
    };
    const promise = (async () => {
      const asked = now();
      const linux = await guest({ ...GUEST, stamp });
      const user = linux.user(stamp);
      const { target, prefix: path } = await prepare(user, stamp);
      const [file, ...args] = argv;
      const began = now();
      child = await target.linux.spawn(
        'box64',
        [`${target.wine}/bin/wine`, target.linux.path(file), ...args.map(String)],
        {
          user,
          cwd: target.linux.path(cwd),
          env: { ...target.linux.env(env), ...wineEnv(path) },
          pty: false,
        }
      );
      info.runs++;
      stdio.started?.({ pid: child.pid });
      if (killed) kill(killed);
      signal?.addEventListener?.('abort', () => kill('SIGHUP'), { once: true });
      const pumps = [drain(child.stdout, stdio.stdout), drain(child.stderr, stdio.stderr)];
      void feed(child, stdio.stdin).catch(() => {});
      const end = await Promise.resolve(child.ended).catch((error) => ({ type: 'error', error }));
      await Promise.all(pumps).catch(() => {});
      if (end.type === 'error') throw end.error;
      return { ...exitOf(end), ms: Math.round(now() - began), stagedMs: Math.round(began - asked) };
    })();
    promise.kill = kill;
    return promise;
  }

  return { info, prepare, run };
}
