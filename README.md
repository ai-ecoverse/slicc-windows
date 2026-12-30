# slicc-windows

![Sliccy, a felt ice-cream cone, and four animals look out of the open windows of a felt house](https://raw.githubusercontent.com/ai-ecoverse/slicc-windows/main/docs/hero.webp)

`@ai-ecoverse/slicc-windows` runs Windows programs from seven's shell, as if they were native:

```sh
./curl.exe -s http://registry.npmjs.org/unkernel | jq -r .name
printf 'url = "http://registry.npmjs.org/unkernel/latest"\n' | ./curl64.exe -s -K -
windows ./setup.exe /?
```

It is an optional SLICC runtime: nothing of it ships with seven. Install it from Install / Update → Optional packages → Windows, or `pnpm add -g @ai-ecoverse/slicc-windows`. The programs' stdout and stderr stay apart, stdin is piped through, and the exit status is the program's.

Two engines, picked by the program's PE header:

| Program | Engine | Needs |
| --- | --- | --- |
| PE32, i386 | [Boxedwine](https://github.com/danoon2/Boxedwine) (GPL-2.0): a 32-bit Wine 11 on Boxedwine's emulated Linux and x86 CPU, built for wasm, in a Web Worker per user | `@ai-ecoverse/wasm-boxedwine` and `@ai-ecoverse/boxedwine-fs` |
| PE32+, x86-64 | Wine 10 (LGPL-2.1) on box64, in slicc-linux's Debian guest | `@ai-ecoverse/slicc-linux`, `@ai-ecoverse/slicc-debian`, `@ai-ecoverse/slicc-box64` and `@ai-ecoverse/wine64-fs` |
| anything else (arm64, DOS, a file that only starts with `MZ`) | none | refused with 126 |

## The package

- **Commands:** `windows <program.exe> [args…]` runs a program by its path (a bare name is taken relative to the working directory). `windows-binfmt` is the same with `--binfmt`, for slicc-kernel's binfmt rule.
- **Rule `pe-mz`:** magic `4d5a`, mask `ffff`, offset 0, `preserveArgv0`, command `windows-binfmt`. Every file that starts with `MZ` runs through it, so `./curl.exe` works without `windows`. The rule needs slicc-kernel 1.195.0 or later (binfmt rules by magic, `engines.slicc-kernel`); bios's `/os/runtimes` stub uses the same id and loses to this package when it is installed.
- **Runtime:** `slicc.runtime` is `{ id: 'windows', label: 'Windows', page: './dist/page.mjs', facade: { name: 'windows', port: 7402 } }`. bios imports the page module from the installed package and calls `activate(host)`, which serves the `windows` facade itself (slicc-runtime's `activateRuntime`), so the launcher and its server always come from the same copy of slicc-runtime.
- **Build:** `dist/windows.mjs` (the launcher) and `dist/page.mjs` are `src/launcher/windows.mjs` and `src/page/index.mjs` bundled with slicc-runtime's bundler, since a JS command and a page module can't import bare specifiers; `dist/worker.js` is `src/page/worker.js`. `npm pack` builds them (`prepack`).

## How a run goes

1. The launcher (slicc-runtime's `runLauncher`) reads the file's header. A file that isn't a PE gets `windows: <file>: not a Windows program`; a PE that no engine runs gets slicc-runtime's `explain()` text, such as `./arm.exe: a Windows program (PE32+ arm64, console). Seven can't run it: seven runs i386 and x86-64 Windows programs only.` Both exit 126.
2. It connects to `SLICC_WINDOWS_URL` and sends `HELLO` with the file, argv0, arguments, cwd, environment, the sniffed header, the machine and, for PE32 programs, the stamps of the files it may stage. Without the facade it says `windows: the Windows runtime isn't running (…)` or `this kernel has no Windows runtime`, and exits 126.
3. The page module picks the engine by the machine, checks that its pieces are installed and runs the program. Output comes back credit-limited, stdin goes in credit-limited, `SIGINT`, `SIGTERM`, `SIGHUP`, `SIGQUIT` and the user signals are forwarded, and the exit status (or the signal, which the launcher then raises on itself) ends the run.

## Missing pieces

A missing piece fails the run with 126 and slicc-runtime's two-line message, the first line saying what the file is and the next ones what to install:

```
./curl.exe: a Windows program (PE32 i386, console). Seven can run it with Windows:
  Install / Update → Optional packages → Windows, or: pnpm add -g @ai-ecoverse/wasm-boxedwine @ai-ecoverse/boxedwine-fs
```

```
./curl64.exe: a Windows program (PE32+ x86-64, console). Seven can run it with Linux, Debian Linux root image, x86-64 Linux (box64) and 64-bit Windows (Wine):
  Install / Update → Optional packages → Linux, or: pnpm add -g @ai-ecoverse/slicc-linux
  Install / Update → Optional packages → Debian Linux root image, or: pnpm add -g @ai-ecoverse/slicc-debian
  Install / Update → Optional packages → x86-64 Linux (box64), or: pnpm add -g @ai-ecoverse/slicc-box64
  Install / Update → Optional packages → 64-bit Windows (Wine), or: pnpm add -g @ai-ecoverse/wine64-fs
```

Only the pieces that are missing are listed. A package counts as installed when `host.files(pkg, 'package.json')` answers. The PE32 engine's packages are `dependencies` (exact versions, which move with this package's releases), and pnpm installs them with this package; when one is missing anyway the run says so. The PE32+ pieces are separate catalog rows, since they are slicc-linux's too. When slicc-linux itself refuses (a root image built for another unkernel), its message is passed on as it is. Without this package at all, bios's `/os/runtimes` stub prints the same kind of message.

## PE32: Boxedwine

- **One box per user, in the kernel-owner tab.** The page module starts a Web Worker (`dist/worker.js`) on a user's first PE32 run and keeps it. The user is the facade stamp's uid, which no program can forge, so the cone and each scoop have a guest of their own and never see what another user's runs staged or wrote; each user's first run boots its own box. The worker runs `boxedwine.js` from `@ai-ecoverse/wasm-boxedwine` (`slicc.boxedwine.engine`, default `engine/`), which the page hands it as the OPFS file (or fetched, when OPFS doesn't have it) and the worker imports from a `blob:` URL, and loads `boxedwine.wasm` next to it through `host.files`.
- **The Wine file system** is `@ai-ecoverse/boxedwine-fs`'s `TinyCore15Wine11.0-web.zip` (`slicc.boxedwine.zip`), handed to the worker as the OPFS file the package installed (Emscripten's WORKERFS reads it in place, without a copy), or fetched into a Blob when OPFS doesn't have it. The zip carries a ready prefix in `/home/username/.wine`.
- **Boot, once:** `wineserver -p -f` is the first process and stays, then `wine cmd /c exit 0` brings the prefix up (services, explorer, winedevice) before the first program, which therefore doesn't inherit those processes' pipes. About 20 s; later runs reuse it.
- **Runs at once** each stage and start on their own; staging answers are matched to their run.
- **Each run** is `/opt/wine/bin/wine <path> args…` in the caller's cwd: seven's `/home/demo/curl.exe` is `/home/demo/curl.exe` in the guest and `Z:\home\demo\curl.exe` in Wine. The guest gets a fixed environment (`HOME=/home/username`, `WINEDEBUG=-all`, `WINELOADERNOEXEC=1`, `WINEDLLOVERRIDES=winemenubuilder.exe=d`, `SLICC_WINDOWS=1`) plus the caller's variables, without `PATH`, `HOME`, `PWD`, `SHELL`, `TMPDIR`, `USER`, `WINE*`, `SLICC_*` and `*_proxy`. Everyone runs as Boxedwine's `username`.
- **Stdio:** the program's fds 0, 1 and 2 are host socketpairs, so Wine sees pipes, never a console. EOF on stdin closes the pair. The run ends when the program's process ends, even if a Wine child still holds its pipes.
- **Network:** Boxedwine's socket transport lives in the worker. It answers DNS itself (an A record with a synthetic `198.18.x.y` that remembers the name, no AAAA), keeps TCP to `127.0.0.1` inside the worker (curl's resolver thread needs a loopback socketpair), and sends every other `connect()` to the page, which opens `host.network.dial(name, port)`: a CONNECT tunnel through the kernel's proxy, so the program reaches exactly what seven's programs reach, with 1 MiB of credit each way. bios upgrades a guest's plain `http://` on a default port to `https://`.

### What a PE32 program sees

Boxedwine's guest file system is the zip plus the worker's memory, not seven's file system. The launcher stages files into the calling user's box, as that user:

- **Visible:** the program itself, and the regular files of its working directory up to 1 MiB each that the user may read, at most 64 of them (the first 64 the directory lists), at their own paths. They are copied once and kept by size and mtime, so a warm run copies nothing. A file staged once stays in that user's box until the tab reloads, even if its mode changes later.
- **Written back:** every file in the working directory that the program created or changed is written to seven's file system after the run, through the launcher's `ctx.fs.writeFile`, so it belongs to the caller and slicc-kernel sees an ordinary write.
- **Not visible:** subdirectories, files over 1 MiB, files elsewhere in seven's file system, and seven's `/tmp`. Writes outside the working directory stay in the worker's memory and are gone at the next reload. A file that only the run's later part needs (one the program downloads and reads back) works, since it lives in the guest until the run ends.

## PE32+: Wine on box64 in slicc-linux's Debian guest

- **The guest:** slicc-linux's page module exports `guest(options)` next to `activate`. The page module takes it from `host.module('@ai-ecoverse/slicc-linux')` when the host has that, else it imports `host.files('@ai-ecoverse/slicc-linux', slicc.runtime.page)` with `?v=<version>`, the URL bios imports, so it is the same module instance and the same Debian VM as `linux-binfmt` uses, not a second one. It asks for `{ distro: 'debian', box64: true, layers: ['wine64'], stamp }`, with the kernel's stamp of the program that started it, and takes the module anew for each program. With `host.module`, an update of slicc-linux therefore applies without a reload. slicc-linux attaches every installed layer (`slicc.layer`) at boot, and `layers.wine64` is where `@ai-ecoverse/wine64-fs`'s erofs image (Kron4ek's `wine-10.0-amd64-wow64` without the i386 parts, 357 MB) is mounted read-only.
- **Setup, once per guest boot,** as root: a tmpfs on `/tmp/.wine-0` and `/tmp/.wine-<uid of user>`, since the guest's `/tmp` is seven's (9p) and Wine's server socket needs a local directory, and the prefix base, mode 1777.
- **The prefix, booted once:** per guest user (`root` for uid 0, else `user`, slicc-linux's mapping), `WINEPREFIX=<base>/prefix-<user>`, created by that user, then `wineserver -p -f` kept running in the background (slicc-linux may stop the box while only that runs, and the next program starts both again), and `box64 <wine64>/bin/wine wineboot -i` when the prefix has no `system.reg` yet (about 45 s). The base is `<data>/windows` on slicc-linux's persistent data disk (`/data`, ext4 in IndexedDB) when the guest has one, so a reload keeps the booted prefix and the next first run takes about 17 s (the guest's boot and Wine's services) instead of about 50 s. When another tab holds the data disk, the prefix lives in the guest's overlay (`/var/lib/slicc-windows`) and is booted again after each reload.
- **Each run** is `box64 <wine64>/bin/wine <guest path> args…` on pipes, as the caller's guest user, in the guest path of the cwd, with slicc-linux's mapping of the caller's environment (its proxy variables included) plus `WINEDEBUG=-all`, `WINEDLLOVERRIDES=mscoree,mshtml=;winemenubuilder.exe=d`, `BOX64_LOG=0`, `BOX64_NOBANNER=1` and `WINEPREFIX`.
- **Files:** the program reads and writes seven's file system through the guest's 9p mount, under slicc-linux's path mapping: seven's top-level directories are bind-mounted at their own paths (`/home/demo/x` is `/home/demo/x`), the rest under `/mnt/slicc`. Nothing is staged, so everything the guest's user may reach is visible, at any size, and every write is seven's.
- **Network:** through slicc-linux's guest network, which is `host.network.dial` too (curl honours the proxy variables).

## Timings

Chrome for Testing on an M-series Mac, this repo's integration tests:

| | ms |
| --- | --- |
| PE32: first `curl.exe --version` (engine, zip, wineserver, prefix) | 41,000 |
| PE32: warm `curl.exe --version`, end to end from bash | 2,800 |
| PE32: warm `printf … \| curl.exe -s -K -` | 3,200 |
| PE32+: first `curl64.exe --version` (guest, layers, `wineboot -i`) | 46,000–53,000 |
| PE32+: warm `curl64.exe --version` | 2,400–3,100 |
| PE32+: warm `printf … \| curl64.exe -s -K -` | 3,500–4,400 |
| PE32+: first run after a reload, prefix kept on the data disk | 17,000 |

The PE32 rows are from before `wasm-boxedwine` 26.1.1-1. On GitHub's Linux runner that version took the first run from 68,000 to 19,000 ms and a warm one from 5,300 to 2,400.

## Not yet

- No tty: stdin, stdout and stderr are always pipes, so Ctrl-C reaches the program only as a forwarded `SIGINT`.
- PE32: the guest root lives in the worker's memory, so a reload boots Boxedwine and its prefix again (about 20 s), and each user's box costs its own boot and memory. Files are staged, not shared (above).
- `wasm-boxedwine` before 26.1.0-2 can't stage a file directly into a directory the Wine zip already has (such as `/home/username`, homescoop#2271): such files stay invisible, and when it's the program itself the run fails with `windows: can't copy <path> … into the Windows box; run it from another directory`.
- The Boxedwine engine is homescoop's build of a pinned Boxedwine commit with the host-exec and headless patch; that patch isn't upstream yet.

## Develop

```sh
npm install
npm run lint
npm run test:unit
npm test
```

slicc-runtime is a build-time dependency only (`^1.0.0`): the launcher and the page module carry their copy of it.

`npm test` runs `test/integration/*.test.mjs` in Chrome for Testing through slicc-shared-web's harness, on `SLICC_CDP_PORTS=9380-9389` unless that's set. A harness page (`test/integration/host/`) boots slicc-kernel with `users: 'off'`, installs bash, coreutils and the packed tarballs into OPFS at `/opt/slicc/runtimes/node_modules`, implements bios's `RuntimeHost` (files, `network.dial` through the kernel's proxy, `serveFacade`, `runtimes()`), activates each runtime's page module and runs shell lines through the kernel. `http://fixture.test/…` reaches the harness's own server, so no test needs the internet once its assets are cached. Assets are fetched with pinned URLs, sizes and sha256 into `node_modules/.cache/slicc-windows/`: the last official win32 curl, 8.15.0_5 (from this repository's `test-files` release, or else from the Wayback Machine's copy of curl.se, sha256 `54980467…`), the win64 curl 8.23.0_10 (`71571043…`), and Boxedwine's v48 web zip (`be55b078…`). They go through `node:https`, not `fetch`: the Wayback Machine answers 429 to every request with a `Sec-Fetch-Mode` header, and Node's `fetch` always sends one. A download that gets a 429 or a 503 waits as long as its `Retry-After` says, at most 2 minutes; any other failure, or one without `Retry-After`, waits 2, 4, 8… seconds. A 429 gets 6 attempts, anything else 3. On CI the `assets` job keeps the two curl zips in an Actions cache keyed on their sha256s, fetching them only when the cache misses, and hands them to the test shard as the `windows-assets` artifact, which a download takes from `$SLICC_ARTIFACTS/windows-assets/` before the network once its size and sha256 check out.

| Variable | |
| --- | --- |
| `SLICC_TARBALLS` | a directory with the `wasm-boxedwine` and `boxedwine-fs` tarballs; without it and `SLICC_BOXEDWINE_BUILD` the tests take them from npm, and skip while they aren't published |
| `SLICC_BOXEDWINE_BUILD` | without `SLICC_TARBALLS`: a headless Boxedwine build (`boxedwine.js`, `boxedwine.wasm`) to pack stand-in engine packages from, with the v48 zip |
| `SLICC_BIOS_DIR` | a slicc-bios checkout with runtime hosting (`npm ci` done), for `bios.test.mjs` |
| `SLICC_KERNEL_TARBALL` | a slicc-kernel tarball to boot instead of the locked one (1.195.0, the first with binfmt rules by magic); for `bios.test.mjs` it replaces the kernel in that slicc-bios checkout's lock, which needs 1.195.0 or later for the `pe-mz` rule |
| `SLICC_LINUX_TARBALLS` | `:`-separated directories with the `slicc-linux`, `wasm-unkernel`, `slicc-debian`, `slicc-box64` and `wine64-fs` tarballs, for `win64.test.mjs` |

The tests: `users.test.mjs` runs the kernel with `users: 'enforce'`, a cone and a scoop: the scoop's program can't read a file the cone's run staged, and two runs started at once both finish. `bios.test.mjs` boots seven itself from `SLICC_BIOS_DIR` with that checkout's test helpers, places the packed tarballs in `/opt/slicc/runtimes` as bios's installer does, and checks the stub's message before this package is installed, the missing-engine and missing-runtime messages after, then the win32 curl (`--version`, `-K -` from stdin over `https://registry.npmjs.org` through seven's network with `insecure`, exit status 2, a `file://` URL) and, with `SLICC_LINUX_TARBALLS`, the win64 curl. `win32.test.mjs` (the win32 curl: `--version`, a GET, `-K -` from stdin, exit status 2 for an unknown option, stderr apart, `-o` read back), `win64.test.mjs` (the win64 curl: the same, then a reload that keeps the prefix), `binfmt.test.mjs` (`./curl.exe` through the `pe-mz` rule, `/proc/sys/fs/binfmt_misc/pe-mz`), `missing.test.mjs` (the missing-engine, missing-runtime, can't-run and not-running messages), `assets.test.mjs` (the downloads' retries, waits, redirects and headers against a local server, the size and sha256 check, and the CI artifact).

Unit tests live in the gitignored `test/unit/`; the pre-commit hook wants every changed line in `src/` and `scripts/` covered. CI is `ci.yml` on slicc-shared-web's pipeline; releases come from `main` through semantic-release.
