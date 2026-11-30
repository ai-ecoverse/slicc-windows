import { explain } from '@ai-ecoverse/slicc-runtime/explain';
import { runLauncher, stamps } from '@ai-ecoverse/slicc-runtime/launcher';

export const PORT = 7402;
export const USAGE = 'usage: windows <program.exe> [args...]';
const RUNS = new Set(['i386', 'x86_64']);

export function check({ asked, info }) {
  if (info?.format !== 'pe') return `${asked.file}: not a Windows program`;
  if ((info.kind === 'pe32' || info.kind === 'pe32+') && RUNS.has(info.machine)) return null;
  return { message: explain({ argv0: asked.argv0, info }), code: 126 };
}

async function readable(ctx, path) {
  const file = await ctx.open(path, { read: true }).catch(() => null);
  await file?.close();
  return Boolean(file);
}

export async function hello({ ctx, path, info }) {
  if (info.machine !== 'i386') return { machine: info.machine, stamps: [] };
  const staged = [];
  for (const stamp of await stamps(ctx, path, ctx.cwd))
    if (await readable(ctx, stamp.path)) staged.push(stamp);
  return { machine: info.machine, stamps: staged };
}

export default function main(ctx) {
  return runLauncher(ctx, {
    facade: 'windows',
    port: PORT,
    name: 'windows',
    label: 'Windows runtime',
    usage: USAGE,
    tty: false,
    bare: false,
    check,
    hello,
  });
}
