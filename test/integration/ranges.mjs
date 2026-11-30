import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, normalize } from 'node:path';

const HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'range',
  'access-control-expose-headers': 'content-length, content-range, accept-ranges',
  'cross-origin-resource-policy': 'cross-origin',
  'accept-ranges': 'bytes',
  'cache-control': 'no-store',
};
const TYPES = { js: 'text/javascript', mjs: 'text/javascript', wasm: 'application/wasm' };

export function rangeOf(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match) return null;
  const start = match[1] === '' ? size - Number(match[2]) : Number(match[1]);
  const end = match[1] === '' || match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  return start >= 0 && start <= end ? { start, end } : null;
}

export async function rangeServer(roots) {
  const server = createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return res.writeHead(204, HEADERS).end();
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const root = roots.find(([prefix]) => path.startsWith(prefix));
    const file = root && normalize(join(root[1], path.slice(root[0].length)));
    const info = file?.startsWith(root[1]) ? await stat(file).catch(() => null) : null;
    if (!info?.isFile()) return res.writeHead(404, HEADERS).end('not found');
    const type = TYPES[file.split('.').at(-1)] ?? 'application/octet-stream';
    const range = req.headers.range ? rangeOf(req.headers.range, info.size) : null;
    if (req.headers.range && !range)
      return res.writeHead(416, { ...HEADERS, 'content-range': `bytes */${info.size}` }).end();
    const length = range ? range.end - range.start + 1 : info.size;
    res.writeHead(range ? 206 : 200, {
      ...HEADERS,
      'content-type': type,
      'content-length': length,
      ...(range ? { 'content-range': `bytes ${range.start}-${range.end}/${info.size}` } : {}),
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file, range ?? {}).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
