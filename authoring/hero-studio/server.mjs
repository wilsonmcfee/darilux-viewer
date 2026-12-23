// Hero Studio's local server. No dependencies, and nothing here ships: authoring/ sits outside
// public/, so a build never copies it.
//
//   node authoring/hero-studio/server.mjs            http://127.0.0.1:5190/
//
// Two ideas carry it:
//
//   1. SCANS COME OUT OF GIT, NOT OFF DISK. /git/<commit>/* is read from the objects of origin/main, so the
//      page always shows the scans and studios.js that are on the live site, whatever branch any
//      worktree is on, and no second copy of ~500 MB of splats has to exist. The commit is resolved
//      when the page asks for the room list, so one visit never mixes two versions of a room.
//      The one exception is a vocal booth that is not live yet: booths.mjs serves it from the pipeline.
//   2. WHAT IS AUTHORED IS A FILE. points/<room>.json, written on every change, so other sessions
//      and scripts can read it. Each save names the revision it started from; a stale one is refused
//      rather than overwriting someone else's work, and the previous version is kept in history/.
//
// /viewer/ is the site's own page, from this folder, as it would be after a merge with the live site: today's
// rooms and scans, and the points saved here a moment ago (its js/tour-points.js is made on the way out).

import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { readFile, writeFile, mkdir, readdir, unlink, rename } from 'node:fs/promises';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIVE_REF, POINTS, REPO, git, liveStudios, mergedFile, resolveRef, savedPoints } from './live.mjs';
import { tourPoints, tourPointsFile } from './tour-block.js';
import { addTo, boothFile, withBooths } from './booths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 5190;
const TOUR_REF = process.env.TOUR_REF || 'origin/tour/elegance-global';
const HISTORY = join(POINTS, 'history');
const PHOTOS = process.env.POINTS_DIR ? join(POINTS, 'photos') : join(HERE, 'photos');
const KEEP_HISTORY = 30;

const TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png',
    '.svg': 'image/svg+xml', '.sog': 'application/octet-stream'
};
const type = (p) => TYPES[extname(p).toLowerCase()] ?? 'application/octet-stream';

// what the previewed viewer takes from the live site rather than from this folder
const FROM_LIVE = /^(splats\/|js\/studios\.js$|css\/site\.css$)/;

const send = (res, code, body, headers = {}) => {
    res.writeHead(code, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(body);
};
const json = (res, code, value) => send(res, code, JSON.stringify(value), { 'Content-Type': 'application/json' });

// a path from a URL, or null if it tries to leave its folder
function clean(p) {
    let s;
    try { s = decodeURIComponent(p); } catch { return null; }
    const n = normalize(s).split(sep).join('/').replace(/^\/+/, '');
    return !n || n.startsWith('..') || n.includes('\0') || n.includes(':') ? null : n;
}

async function body(req, limit) {
    const parts = [];
    let size = 0;
    for await (const part of req) {
        size += part.length;
        if (size > limit) throw Object.assign(new Error('too large'), { code: 413 });
        parts.push(part);
    }
    return Buffer.concat(parts);
}

const readPoints = async (room) => {
    try { return JSON.parse(await readFile(join(POINTS, `${room}.json`), 'utf8')); } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
    }
};

async function savePoints(room, next) {
    const prev = await readPoints(room);
    if ((prev?.rev ?? 0) !== (next.rev ?? 0)) return { code: 409, value: { error: 'changed elsewhere', current: prev } };
    await mkdir(HISTORY, { recursive: true });
    if (prev) {
        // one backup a minute is plenty: a slider drag is a hundred saves of the same idea
        const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
        await writeFile(join(HISTORY, `${room}.${stamp}.json`), JSON.stringify(prev, null, 2), { flag: 'wx' }).catch(() => {});
        const old = (await readdir(HISTORY)).filter((f) => f.startsWith(`${room}.`)).sort();
        for (const f of old.slice(0, -KEEP_HISTORY)) await unlink(join(HISTORY, f)).catch(() => {});
    }
    const value = { ...next, rev: (prev?.rev ?? 0) + 1, savedAt: new Date().toISOString() };
    // written beside, then renamed, so a reader never sees half a file
    const tmp = join(POINTS, `.${room}.tmp`);
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`);
    await rename(tmp, join(POINTS, `${room}.json`));
    return { code: 200, value: { rev: value.rev, savedAt: value.savedAt } };
}

// a booth that is not live yet, off the pipeline's disk; false if the path is not one
async function sendBooth(res, path) {
    const file = boothFile(path), data = file && await readFile(file).catch(() => null);
    if (!data) return false;
    send(res, 200, data, { 'Content-Type': type(path), 'Content-Length': data.length });
    return true;
}

const queues = new Map();       // saves of one room run one after another
const inTurn = (key, fn) => {
    const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
    queues.set(key, run.catch(() => {}));
    return run;
};

const LOCAL = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

const server = createServer(async (req, res) => {
    try {
        // only this machine's own page may talk to it: the Host check stops a site that points its own
        // name at 127.0.0.1, the Origin check stops another page from saving over the points
        if (!LOCAL.has(req.headers.host)) return send(res, 403, 'local only');
        const origin = req.headers.origin;
        if (req.method !== 'GET' && req.method !== 'HEAD' && origin && !LOCAL.has(origin.replace(/^https?:\/\//, ''))) return send(res, 403, 'local only');

        const { pathname, searchParams } = new URL(req.url, 'http://x');
        const seg = pathname.split('/').filter(Boolean);

        if (seg[0] === 'api' && seg[1] === 'source') {
            const [live, tour] = await Promise.all([resolveRef(LIVE_REF), resolveRef(TOUR_REF).catch(() => null)]);
            return json(res, 200, { live, tour, liveRef: LIVE_REF, folder: join(POINTS) });
        }

        if (seg[0] === 'api' && seg[1] === 'points' && /^[a-z0-9-]+$/.test(seg[2] ?? '')) {
            const room = seg[2];
            if (req.method === 'GET') return json(res, 200, await readPoints(room));
            if (req.method === 'PUT') {
                const next = JSON.parse((await body(req, 2e6)).toString('utf8'));
                if (!next || !Array.isArray(next.points)) return json(res, 400, { error: 'no points' });
                const { code, value } = await inTurn(room, () => savePoints(room, next));
                return json(res, code, value);
            }
        }

        if (seg[0] === 'api' && seg[1] === 'photo' && req.method === 'PUT' && /^[a-z0-9-]+\.(webp|png)$/.test(seg[2] ?? '')) {
            await mkdir(PHOTOS, { recursive: true });
            const file = join(PHOTOS, seg[2]);
            await writeFile(file, await body(req, 40e6));
            return json(res, 200, { file });
        }

        // How busy the graphics card is, so the page can keep out of the way of a training run.
        if (seg[0] === 'api' && seg[1] === 'gpu') {
            const load = await new Promise((resolve) => execFile('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 5000 },
                (err, out) => resolve(err ? null : Math.max(...out.trim().split(/\s+/).map(Number)))));
            return json(res, 200, { load: Number.isFinite(load) ? load : null });
        }

        // /git/<commit>/<path under public/>: immutable, so the browser may keep it
        if (seg[0] === 'git' && /^[0-9a-f]{40}$/.test(seg[1] ?? '')) {
            const p = clean(seg.slice(2).join('/'));
            if (!p) return send(res, 400, 'bad path');
            const data = await git('cat-file', 'blob', `${seg[1]}:public/${p}`).catch(() => null);
            // ?booths: the room list with the booths that are not live yet, so not immutable
            if (data && p === 'js/studios.js' && searchParams.has('booths')) return send(res, 200, withBooths(data.toString('utf8')), { 'Content-Type': type(p) });
            if (!data) return await sendBooth(res, p) || send(res, 404, 'not in that commit');
            return send(res, 200, data, { 'Content-Type': type(p), 'Content-Length': data.length, 'Cache-Control': 'private, max-age=604800, immutable' });
        }

        // the page itself, and the viewer modules it shares with the live site
        if (pathname === '/viewer') { res.writeHead(302, { Location: '/viewer/' }); return res.end(); }
        const shared = seg[0] !== 'viewer' ? null : seg.length > 1 ? clean(seg.slice(1).join('/')) : 'index.html';
        if (shared && FROM_LIVE.test(shared)) {
            const data = await mergedFile(shared).catch(() => null);
            if (data && shared === 'js/studios.js') return send(res, 200, withBooths(data.toString('utf8')), { 'Content-Type': type(shared) });
            if (!data && await sendBooth(res, shared)) return;
            return data ? send(res, 200, data, { 'Content-Type': type(shared), 'Content-Length': data.length }) : send(res, 404, 'not on the live site');
        }
        if (shared === 'js/tour-points.js') {
            const [current, saved, studios] = await Promise.all([readFile(join(REPO, 'public', shared), 'utf8'), savedPoints(), liveStudios()]);
            return send(res, 200, tourPointsFile(current, tourPoints(saved, addTo(studios))), { 'Content-Type': type(shared) });
        }
        const p = shared ?? clean(pathname === '/' ? 'index.html' : pathname);
        if (!p) return send(res, 400, 'bad path');
        const data = await readFile(shared ? join(REPO, 'public', p) : join(HERE, p)).catch(() => null);
        if (!data) return send(res, 404, 'not found');
        return send(res, 200, data, { 'Content-Type': type(p) });
    } catch (err) {
        json(res, err.code === 413 ? 413 : 500, { error: String(err.message ?? err) });
    }
});

server.listen(PORT, '127.0.0.1', () => console.log(`Hero Studio  http://127.0.0.1:${PORT}/`));
