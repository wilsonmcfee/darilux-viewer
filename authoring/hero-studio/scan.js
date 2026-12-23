// The scan as geometry: where its splats actually are, so a line can be measured against them.
//
// The engine keeps no splat positions for a streamed build, so this decodes them from the same files it
// draws (SOG v2, finest level) and answers the three questions authoring asks:
//   cast()      how far away is the first solid thing along this ray?
//   clearance() is there anything here the camera would be inside of?
//   plan()      what does the room look like from above?
//
// "Solid" is judged the way the renderer does it: walk outward, let each splat near the ray block its
// share of the light by its opacity and its distance from the ray, and call it the surface where half
// the light is gone.

const SH0 = 0.28209479177387814;

async function pixels(url) {
    const blob = await (await ok(url)).blob();
    const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const cv = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    return ctx.getImageData(0, 0, cv.width, cv.height).data;
}

async function ok(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${res.status} for ${url}`);
    return res;
}

export class Scan {
    static async load(src, { rotation = [0, 0, 180], unitsPerMetre = 1, signal } = {}) {
        const root = src.slice(0, src.lastIndexOf('/') + 1);
        const lod = await (await ok(src)).json();
        const files = (lod.filenames ?? []).filter((f) => f.startsWith('0_'));
        const parts = await Promise.all(files.map(async (f) => {
            const dir = root + f.slice(0, f.lastIndexOf('/') + 1);
            const meta = await (await ok(root + f)).json();
            const [lo, hi, sc, c0] = await Promise.all([
                pixels(dir + meta.means.files[0]), pixels(dir + meta.means.files[1]),
                pixels(dir + meta.scales.files[0]), pixels(dir + meta.sh0.files[0])
            ]);
            return { meta, lo, hi, sc, c0 };
        }));
        if (signal?.aborted) return null;
        return new Scan(parts, rotation, unitsPerMetre);
    }

    constructor(parts, rotation, unitsPerMetre) {
        this.unitsPerMetre = unitsPerMetre;
        const total = parts.reduce((s, p) => s + p.meta.count, 0);
        const pos = new Float32Array(total * 3), size = new Float32Array(total);
        const alpha = new Uint8Array(total), rgb = new Uint8Array(total * 3);
        const turn = eulerMatrix(rotation);
        let n = 0;
        for (const { meta, lo, hi, sc, c0 } of parts) {
            const { mins, maxs } = meta.means;
            const scale = meta.scales.codebook.map((v) => Math.exp(v));
            const col = meta.sh0.codebook.map((v) => Math.max(0, Math.min(255, (0.5 + SH0 * v) * 255)));
            const p = [0, 0, 0];
            for (let i = 0; i < meta.count; i++) {
                const o = i * 4, a = c0[o + 3];
                if (a < 20) continue;                       // haze; it blocks no light worth counting
                for (let k = 0; k < 3; k++) {
                    const q = (hi[o + k] * 256 + lo[o + k]) / 65535;
                    const v = mins[k] + (maxs[k] - mins[k]) * q;
                    p[k] = Math.sign(v) * (Math.exp(Math.abs(v)) - 1);
                }
                pos[n * 3] = turn[0] * p[0] + turn[1] * p[1] + turn[2] * p[2];
                pos[n * 3 + 1] = turn[3] * p[0] + turn[4] * p[1] + turn[5] * p[2];
                pos[n * 3 + 2] = turn[6] * p[0] + turn[7] * p[1] + turn[8] * p[2];
                // a flat splat is as wide as its middle axis: the largest alone overstates a sliver
                const s = [scale[sc[o]], scale[sc[o + 1]], scale[sc[o + 2]]].sort((x, y) => x - y);
                size[n] = Math.sqrt(s[1] * s[2]);
                alpha[n] = a;
                rgb[n * 3] = col[c0[o]]; rgb[n * 3 + 1] = col[c0[o + 1]]; rgb[n * 3 + 2] = col[c0[o + 2]];
                n++;
            }
        }
        this.count = n;
        this.pos = pos.subarray(0, n * 3);
        this.size = size.subarray(0, n);
        this.alpha = alpha.subarray(0, n);
        this.rgb = rgb.subarray(0, n * 3);
        this._bounds();
        // no known scale: a room as high as rooms are in metres is in metres, else call its height 2.5 m
        const high = this.ceiling - this.floor;
        this.unitsPerMetre ??= high > 1.9 && high < 4.2 ? 1 : high / 2.5;
        this._grid();
    }

    // The room, not its strays: the middle 99% each way. Floor and ceiling are the two heights where
    // splats pile up, which survives a rug, a cable tray and a scan whose floor is not at zero.
    _bounds() {
        const { pos, count } = this;
        const step = Math.max(1, Math.floor(count / 200000));
        const axis = [[], [], []];
        for (let i = 0; i < count; i += step) for (let k = 0; k < 3; k++) axis[k].push(pos[i * 3 + k]);
        this.min = []; this.max = [];
        axis.forEach((a, k) => {
            a.sort((x, y) => x - y);
            this.min[k] = a[Math.floor(a.length * 0.004)];
            this.max[k] = a[Math.floor(a.length * 0.996)];
        });
        const h = this.max[1] - this.min[1], bins = new Float32Array(120);
        for (const y of axis[1]) {
            const b = Math.floor(((y - this.min[1]) / h) * bins.length);
            if (b >= 0 && b < bins.length) bins[b]++;
        }
        const top = (from, to) => { let best = from; for (let i = from; i < to; i++) if (bins[i] > bins[best]) best = i; return best; };
        const at = (b) => this.min[1] + ((b + 0.5) / bins.length) * h;
        this.floor = at(top(0, 30));
        this.ceiling = at(top(84, bins.length));
        if (this.ceiling - this.floor < h * 0.5) this.ceiling = this.max[1];
    }

    // splats bucketed into cells, so a ray looks at the few hundred beside it and not at all 2.5 million
    _grid() {
        const { pos, count, unitsPerMetre } = this;
        const cell = this.cell = 0.07 * unitsPerMetre;
        const pad = cell * 2;
        this.o = this.min.map((v) => v - pad - 0.4 * unitsPerMetre);
        this.dim = this.max.map((v, k) => Math.max(1, Math.ceil((v + pad + 0.4 * unitsPerMetre - this.o[k]) / cell)));
        const [nx, ny, nz] = this.dim;
        const start = new Uint32Array(nx * ny * nz + 1), of = new Int32Array(count);
        for (let i = 0; i < count; i++) {
            const c = this._cellOf(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
            of[i] = c;
            if (c >= 0) start[c + 1]++;
        }
        for (let c = 0; c < start.length - 1; c++) start[c + 1] += start[c];
        const at = start.slice(), items = new Uint32Array(start[start.length - 1]);
        for (let i = 0; i < count; i++) if (of[i] >= 0) items[at[of[i]]++] = i;
        this.start = start;
        this.items = items;
        this.seen = new Uint32Array(nx * ny * nz);
        this.stamp = 0;
    }

    _cellOf(x, y, z) {
        const i = Math.floor((x - this.o[0]) / this.cell), j = Math.floor((y - this.o[1]) / this.cell), k = Math.floor((z - this.o[2]) / this.cell);
        return i < 0 || j < 0 || k < 0 || i >= this.dim[0] || j >= this.dim[1] || k >= this.dim[2] ? -1 : i + this.dim[0] * (j + this.dim[1] * k);
    }

    // Everything solid along a ray, nearest first: { near, surface, blocked(t) } or null.
    //   near     where it starts to be something (10% of the light gone)
    //   surface  where it is a surface (half gone)
    cast(origin, dir, reach) {
        const { pos, size, alpha, start, items, cell, unitsPerMetre } = this;
        const far = reach ?? 12 * unitsPerMetre, hits = [];
        const stamp = ++this.stamp, r = 1;
        for (let t = 0; t <= far; t += cell * 0.5) {
            const i0 = Math.floor((origin[0] + dir[0] * t - this.o[0]) / cell);
            const j0 = Math.floor((origin[1] + dir[1] * t - this.o[1]) / cell);
            const k0 = Math.floor((origin[2] + dir[2] * t - this.o[2]) / cell);
            for (let k = Math.max(0, k0 - r); k <= Math.min(this.dim[2] - 1, k0 + r); k++) {
                for (let j = Math.max(0, j0 - r); j <= Math.min(this.dim[1] - 1, j0 + r); j++) {
                    for (let i = Math.max(0, i0 - r); i <= Math.min(this.dim[0] - 1, i0 + r); i++) {
                        const c = i + this.dim[0] * (j + this.dim[1] * k);
                        if (this.seen[c] === stamp) continue;
                        this.seen[c] = stamp;
                        for (let q = start[c]; q < start[c + 1]; q++) {
                            const s = items[q], x = pos[s * 3] - origin[0], y = pos[s * 3 + 1] - origin[1], z = pos[s * 3 + 2] - origin[2];
                            const u = x * dir[0] + y * dir[1] + z * dir[2];
                            if (u <= 0.02 * unitsPerMetre || u > far) continue;
                            const off2 = x * x + y * y + z * z - u * u;
                            const w = Math.min(size[s], 0.06 * unitsPerMetre) + 0.002 * u;      // the pixel has width too
                            const g = (alpha[s] / 255) * Math.exp(-0.5 * off2 / (w * w));
                            if (g > 0.02) hits.push([u, g]);
                        }
                    }
                }
            }
        }
        hits.sort((a, b) => a[0] - b[0]);
        let light = 1, near = null, surface = null;
        for (const [u, g] of hits) {
            light *= 1 - Math.min(g, 0.99);
            if (near === null && light < 0.9) near = u;
            if (light < 0.5) { surface = u; break; }
        }
        return near === null ? null : { near, surface: surface ?? null };
    }

    // How much solid stuff is within `r` of a point: 0 is open air, 1 and over is inside something.
    clearance(p, r = 0.12 * this.unitsPerMetre) {
        const { pos, alpha, size, start, items, cell } = this;
        let mass = 0;
        const lo = p.map((v, k) => Math.max(0, Math.floor((v - r - this.o[k]) / cell)));
        const hi = p.map((v, k) => Math.min(this.dim[k] - 1, Math.floor((v + r - this.o[k]) / cell)));
        for (let k = lo[2]; k <= hi[2]; k++) for (let j = lo[1]; j <= hi[1]; j++) for (let i = lo[0]; i <= hi[0]; i++) {
            const c = i + this.dim[0] * (j + this.dim[1] * k);
            for (let q = start[c]; q < start[c + 1]; q++) {
                const s = items[q], x = pos[s * 3] - p[0], y = pos[s * 3 + 1] - p[1], z = pos[s * 3 + 2] - p[2];
                // area a splat blocks, against the area of the ball it is in
                if (x * x + y * y + z * z < r * r) mass += (alpha[s] / 255) * Math.min(size[s] * size[s], r * r);
            }
        }
        return (2 * mass) / (r * r);
    }

    inside(p) {
        const pad = 0.05 * this.unitsPerMetre;
        return p.every((v, k) => v > this.min[k] - pad && v < this.max[k] + pad);
    }

    // The room from above with the ceiling lifted off, as a canvas. North is -Z, X runs right.
    plan(px) {
        const pad = 0.15 * this.unitsPerMetre;
        const w = this.max[0] - this.min[0] + 2 * pad, d = this.max[2] - this.min[2] + 2 * pad;
        const k = px / Math.max(w, d), cw = Math.round(w * k), ch = Math.round(d * k);
        const cv = document.createElement('canvas');
        cv.width = cw; cv.height = ch;
        const ctx = cv.getContext('2d'), img = ctx.createImageData(cw, ch), top = new Float32Array(cw * ch).fill(-Infinity);
        const lid = this.floor + (this.ceiling - this.floor) * 0.72;
        for (let i = 0; i < this.count; i++) {
            const y = this.pos[i * 3 + 1];
            if (y > lid || this.alpha[i] < 90) continue;
            const x = (this.pos[i * 3] - this.min[0] + pad) * k, z = (this.pos[i * 3 + 2] - this.min[2] + pad) * k;
            // as wide as the splat is, up to a few pixels, so a floor of sparse splats still closes up
            const r = Math.min(4, this.size[i] * k * 1.1);
            for (let zz = Math.max(0, Math.floor(z - r)); zz <= Math.min(ch - 1, z + r); zz++) for (let xx = Math.max(0, Math.floor(x - r)); xx <= Math.min(cw - 1, x + r); xx++) {
                const q = xx + zz * cw;
                if (y <= top[q]) continue;
                top[q] = y;
                const o = q * 4;
                for (let c = 0; c < 3; c++) img.data[o + c] = Math.min(255, 14 + this.rgb[i * 3 + c] * 1.05);
                img.data[o + 3] = 255;
            }
        }
        ctx.putImageData(img, 0, 0);
        return { canvas: cv, scale: k, x0: this.min[0] - pad, z0: this.min[2] - pad };
    }
}

// PlayCanvas euler degrees (applied X, then Y, then Z) as rows of a 3x3
function eulerMatrix([ex, ey, ez]) {
    const r = Math.PI / 180, [sx, cx, sy, cy, sz, cz] = [Math.sin(ex * r), Math.cos(ex * r), Math.sin(ey * r), Math.cos(ey * r), Math.sin(ez * r), Math.cos(ez * r)];
    return [
        cy * cz, sx * sy * cz - cx * sz, cx * sy * cz + sx * sz,
        cy * sz, sx * sy * sz + cx * cz, cx * sy * sz - sx * cz,
        -sy, sx * cy, cx * cy
    ];
}
