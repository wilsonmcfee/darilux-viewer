// The phone page, to be looked at on a real phone. Serves this worktree's `public` as the live site would, with
// the test panel (panel.js) added to the front page, and keeps what the phone reports in results/phone.jsonl.
//
//   node authoring/phone-test/server.mjs [http port] [https port] [address to listen on]
//
// Listens on this computer only unless an address is given. A phone needs the https one: browsers hide WebGPU
// from a page that did not come over https, and the viewer then falls back to WebGL2 without a word.
import { createServer } from 'node:http';
import { createServer as createSecure } from 'node:https';
import { readFile, writeFile, appendFile, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, '../..'), PUBLIC = join(ROOT, 'public');
const [PORT = 5310, TLS = 5311, HOST = '127.0.0.1'] = process.argv.slice(2);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const TEXT = new Set(['.html', '.js', '.css', '.json', '.svg', '.air']);

async function handle(req, res) {
    try {
        const url = new URL(req.url, 'http://x');
        let p = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
        if (req.method === 'POST' && p === 'report') {
            let text = '';
            for await (const part of req) { text += part; if (text.length > 2e5) break; }
            JSON.parse(text);
            await mkdir(join(HERE, 'results'), { recursive: true });
            await appendFile(join(HERE, 'results/phone.jsonl'), `${text.replace(/\n/g, ' ')}\n`);
            res.writeHead(204);
            return res.end();
        }
        // pictures for the compare page, taken by a page on this computer
        if (req.method === 'POST' && p === 'picture' && /^(::ffff:)?127\.|^::1$/.test(req.socket.remoteAddress)) {
            const name = url.searchParams.get('name') ?? '';
            if (!/^[a-z0-9-]+\.(jpg|webp|png)$/.test(name)) { res.writeHead(400); return res.end(); }
            const parts = [];
            for await (const part of req) parts.push(part);
            await mkdir(join(HERE, 'results/pictures'), { recursive: true });
            await writeFile(join(HERE, 'results/pictures', name), Buffer.concat(parts));
            res.writeHead(204);
            return res.end();
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
        p = normalize(p).split(sep).join('/');
        if (p.startsWith('..') || p.includes(':')) { res.writeHead(400); return res.end(); }
        // the panel needs the viewer on the window, which is what ?debug does; a # in the address survives this
        if (p === 'index.html' && !url.searchParams.has('plain') && !url.searchParams.has('debug')) { url.searchParams.set('debug', ''); res.writeHead(302, { location: `./${url.search}`, 'cache-control': 'no-store' }); return res.end(); }
        // the panel, and the compare page beside it; nothing else of the worktree is served
        const file = p.startsWith('phone-test/') ? join(HERE, p.slice('phone-test/'.length)) : join(PUBLIC, p);
        if (/server\.mjs$|\.pem$|\.jsonl$/.test(p) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); return res.end('not found'); }
        let data = await readFile(file);
        if (p === 'index.html' && !url.searchParams.has('plain')) data = Buffer.from(data.toString('utf8').replace('</body>', '<script type="module" src="phone-test/panel.js"></script>\n</body>'));
        const scan = p.startsWith('splats/'), h = { 'content-type': TYPES[extname(p)] ?? 'application/octet-stream', 'cache-control': scan ? 'max-age=3600' : 'no-store' };
        if (TEXT.has(extname(p)) && /gzip/.test(req.headers['accept-encoding'] ?? '')) { data = gzipSync(data); h['content-encoding'] = 'gzip'; }
        res.writeHead(200, { ...h, 'content-length': data.length });
        res.end(req.method === 'HEAD' ? undefined : data);
    } catch (err) { if (!res.headersSent) res.writeHead(500); res.end(String(err)); }
}

createServer(handle).listen(Number(PORT), HOST, () => console.log(`http://${HOST}:${PORT}/`));
const key = join(HERE, 'results/key.pem'), cert = join(HERE, 'results/cert.pem');
if (existsSync(key) && existsSync(cert)) createSecure({ key: readFileSync(key), cert: readFileSync(cert) }, handle).listen(Number(TLS), HOST, () => console.log(`https://${HOST}:${TLS}/`));
