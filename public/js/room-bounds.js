// The edges of a room, and the arithmetic that keeps a camera inside them. No engine imports: the
// viewer's two rigs, the authoring page and the offline check all use this same file.
//
// Two boundaries, because standing and looking are different questions:
//
//   region   the floor a visitor may walk (walk-region.js), at eye height
//   air      where a camera may be at all: a signed distance field, positive inside, measured off
//            the scan. It covers the space over a desk, where a hero view leans in and nobody stands.
//
// An authored view is never moved. One that sits closer to a surface than the field allows is taken as
// the limit for its own point: the camera may not go further out than the author did.
//
// World units in and out; every distance is in metres. The data is generated: authoring/room-bounds/.

import { ROOM_BOUNDS } from './room-bounds-data.js';
import { WalkRegion } from './walk-region.js';

export const EYE_HEIGHT = 1.55;     // metres above the floor

const FLOOR_CLEAR = 0.3, HEAD_CLEAR = 2.3;  // the heights allowed when only the floor plan is known

export class RoomBounds {
    constructor(data, air = null) {
        this.upm = data.unitsPerMetre;
        this.floorY = data.floorY;
        this.walk = { eyeHeight: EYE_HEIGHT, floorY: data.floorY, unitsPerMetre: data.unitsPerMetre, region: data.region };
        this.region = new WalkRegion(data.region, data.unitsPerMetre);
        this.min = data.air.min;
        this.dims = data.air.dims;
        this.cell = data.air.cell;
        this.air = air?.length === this.dims[0] * this.dims[1] * this.dims[2] ? air : null;
    }

    // metres from the edge at a world point: positive inside, negative outside
    distanceAt(x, y, z) {
        const mx = x / this.upm, my = (y - this.floorY) / this.upm, mz = z / this.upm;
        // Without the field, the walkable floor stands in for it: tighter, and still safe.
        if (!this.air) return Math.min(this.region.distanceAt(x, z), my - FLOOR_CLEAR, HEAD_CLEAR - my);
        const [nx, ny, nz] = this.dims;
        const gx = (mx - this.min[0]) / this.cell - 0.5;
        const gy = (my - this.min[1]) / this.cell - 0.5;
        const gz = (mz - this.min[2]) / this.cell - 0.5;
        const cx = Math.max(0, Math.min(nx - 1.001, gx));
        const cy = Math.max(0, Math.min(ny - 1.001, gy));
        const cz = Math.max(0, Math.min(nz - 1.001, gz));
        const i = Math.floor(cx), j = Math.floor(cy), k = Math.floor(cz);
        const u = cx - i, v = cy - j, w = cz - k;
        const a = this.air, sy = nz, sx = ny * nz;
        const o = i * sx + j * sy + k;
        const c00 = a[o] * (1 - w) + a[o + 1] * w;
        const c01 = a[o + sy] * (1 - w) + a[o + sy + 1] * w;
        const c10 = a[o + sx] * (1 - w) + a[o + sx + 1] * w;
        const c11 = a[o + sx + sy] * (1 - w) + a[o + sx + sy + 1] * w;
        const d = ((c00 * (1 - v) + c01 * v) * (1 - u) + (c10 * (1 - v) + c11 * v) * u) / 100;
        const beyond = Math.hypot(gx - cx, gy - cy, gz - cz) * this.cell;
        return beyond > 0 ? Math.min(d, 0) - beyond : d;
    }

    // Move p (world units, in place) up the field until it is `want` metres inside. False if it got stuck.
    _pushIn(p, want) {
        const e = 0.05 * this.upm;
        for (let n = 0; n < 24; n++) {
            const d = this.distanceAt(p[0], p[1], p[2]);
            if (d >= want) return true;
            const g = [0, 1, 2].map((a) => {
                const q = [...p], r = [...p];
                q[a] += e;
                r[a] -= e;
                return this.distanceAt(...q) - this.distanceAt(...r);
            });
            const L = Math.hypot(...g);
            if (L < 1e-9) return false;
            const step = Math.min(want - d + 0.005, 0.15) * this.upm;
            for (let a = 0; a < 3; a++) p[a] += (g[a] / L) * step;
        }
        return false;
    }

    // How far a value can go from 0 towards `end` before at(value) leaves the room. `floor` is the
    // least distance allowed. Returns something between 0 and end, never past the first exit.
    reach(end, at, floor = 0, steps = 48) {
        let ok = 0;
        for (let i = 1; i <= steps; i++) {
            const v = (end * i) / steps;
            if (this.distanceAt(...at(v)) < floor) return ok;
            ok = v;
        }
        return end;
    }

    // A camera's way from one place to another. `path` is the way it would like to go, an array of
    // world points; the first is where the camera really is and the last is where it must land. Returns
    // null if that way is clear, or else an array of offsets to add along it, which bend it round
    // whatever is there. Both ends stay exactly where they were.
    bend(path) {
        const floor = Math.min(0, this.distanceAt(...path[0]), this.distanceAt(...path[path.length - 1])) - 1e-3;
        const worst = (pts) => pts.reduce((m, p) => Math.min(m, this.distanceAt(...p)), Infinity);
        if (worst(path) >= floor) return null;

        const n = path.length - 1;
        const straight = path.map((_, i) => path[0].map((v, a) => v + ((path[n][a] - v) * i) / n));
        let best = null, bestWorst = -Infinity;
        for (const start of [() => path, () => straight, () => this._route(path[0], path[n], n)]) {
            const from = start();
            if (!from) continue;
            const pts = this._relax(from.map((p) => [...p]));
            const w = worst(pts);
            if (w > bestWorst) { best = pts; bestWorst = w; }
            if (w >= floor) break;
        }
        return this._smooth(path, best.map((p, i) => p.map((v, a) => v - path[i][a])), Math.min(floor, bestWorst));
    }

    // The band ends pressed against whatever it was pushed off, with a corner wherever it leaves it, and a
    // camera flown round a corner jolts. Round them off as far as the room allows: the most smoothing that
    // keeps the way no worse than `floor`, both ends still exactly where they were.
    _smooth(path, offsets, floor) {
        const n = offsets.length - 1;
        const clear = (o) => path.every((p, i) => this.distanceAt(p[0] + o[i][0], p[1] + o[i][1], p[2] + o[i][2]) >= floor);
        let now = offsets.map((o) => [...o]), kept = offsets;
        for (let pass = 1; pass <= 160; pass++) {
            now = now.map((o, i) => (i && i < n ? o.map((v, a) => (now[i - 1][a] + 2 * v + now[i + 1][a]) / 4) : o));
            // a pass that cuts in a little is lifted back out and the next one evens that
            if (pass % 8 === 0) {
                if (clear(now)) { kept = now.map((o) => [...o]); continue; }
                for (let i = 1; i < n; i++) {
                    const p = path[i].map((v, a) => v + now[i][a]);
                    this._pushIn(p, 0.03);
                    now[i] = p.map((v, a) => v - path[i][a]);
                }
            }
        }
        return kept;
    }

    // An elastic band: every pass evens the points out, then lifts the ones that are outside back in.
    _relax(pts) {
        const n = pts.length - 1;
        for (let pass = 0; pass < 60; pass++) {
            const last = pass === 59;
            for (let i = 1; i < n; i++) {
                if (!last) for (let a = 0; a < 3; a++) pts[i][a] += 0.5 * ((pts[i - 1][a] + pts[i + 1][a]) / 2 - pts[i][a]);
                // the ends may be tighter to a surface than the way between them needs to be
                this._pushIn(pts[i], last ? 0.01 : 0.05);
            }
        }
        return pts;
    }

    // The shortest way through the air, cell by cell: for two views with a wall of gear between them.
    _route(a, b, n) {
        if (!this.air) return null;
        const [nx, ny, nz] = this.dims, air = this.air;
        const cellOf = (p) => {
            const q = [...p];
            this._pushIn(q, 0.06);
            const m = [q[0] / this.upm, (q[1] - this.floorY) / this.upm, q[2] / this.upm];
            const c = m.map((v, k) => Math.max(0, Math.min(this.dims[k] - 1, Math.floor((v - this.min[k]) / this.cell))));
            return c[0] * ny * nz + c[1] * nz + c[2];
        };
        const from = cellOf(b), to = cellOf(a);     // searched backwards, so it reads out forwards
        const prev = new Int32Array(nx * ny * nz).fill(-1);
        const queue = [from];
        prev[from] = from;
        for (let h = 0; h < queue.length && prev[to] < 0; h++) {
            const c = queue[h], x = Math.floor(c / (ny * nz)), y = Math.floor(c / nz) % ny, z = c % nz;
            const step = (ok, d) => {
                if (ok && prev[d] < 0 && air[d] > 0) { prev[d] = c; queue.push(d); }
            };
            step(x > 0, c - ny * nz); step(x < nx - 1, c + ny * nz);
            step(y > 0, c - nz); step(y < ny - 1, c + nz);
            step(z > 0, c - 1); step(z < nz - 1, c + 1);
        }
        if (prev[to] < 0) return null;
        const cells = [to];
        while (cells[cells.length - 1] !== from) cells.push(prev[cells[cells.length - 1]]);
        const at = (c) => [
            (this.min[0] + (Math.floor(c / (ny * nz)) + 0.5) * this.cell) * this.upm,
            (this.min[1] + ((Math.floor(c / nz) % ny) + 0.5) * this.cell) * this.upm + this.floorY,
            (this.min[2] + ((c % nz) + 0.5) * this.cell) * this.upm
        ];
        const pts = Array.from({ length: n + 1 }, (_, i) => at(cells[Math.round((i / n) * (cells.length - 1))]));
        pts[0] = [...a];
        pts[n] = [...b];
        return pts;
    }
}

// The offset at fraction k along a bent path (bend() above), or null for a clear one.
export function offsetAt(offsets, k, out = [0, 0, 0]) {
    if (!offsets) { out[0] = out[1] = out[2] = 0; return out; }
    const f = Math.max(0, Math.min(1, k)) * (offsets.length - 1);
    const i = Math.min(Math.floor(f), offsets.length - 2), t = f - i;
    // a curve through the points, not a line between them: the camera's speed has no step at each one
    const p = offsets[Math.max(i - 1, 0)], q = offsets[i], r = offsets[i + 1], s = offsets[Math.min(i + 2, offsets.length - 1)];
    for (let a = 0; a < 3; a++) {
        const m = (r[a] - p[a]) / 2, n = (s[a] - q[a]) / 2, d = r[a] - q[a];
        out[a] = q[a] + t * (m + t * (3 * d - 2 * m - n + t * (m + n - 2 * d)));
    }
    return out;
}

// The bounds measured for a scan, or null. They are found by the scan's own path, so a room whose scan
// is replaced loses its old bounds instead of keeping ones that no longer fit.
export function boundsFor(scan, air = null) {
    const data = ROOM_BOUNDS[scan?.src];
    return data ? new RoomBounds(data, air) : null;
}

export async function loadBounds(scan, base = 'bounds/') {
    const data = ROOM_BOUNDS[scan?.src];
    if (!data) {
        console.warn(`No room bounds for ${scan?.src}: run authoring/room-bounds for this scan`);
        return null;
    }
    try {
        const res = await fetch(base + data.air.file);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return new RoomBounds(data, new Int8Array(await res.arrayBuffer()));
    } catch (err) {
        console.warn('Room bounds: camera field not loaded, holding to the walkable floor instead', err);
        return new RoomBounds(data);
    }
}
