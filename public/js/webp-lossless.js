// A reader for lossless WebP (VP8L, RFC 9649), for browsers that cannot be trusted with a scan's images: see
// scan-images.js. A scan keeps numbers in its images, not pictures, so every byte has to come back as it was
// written, and a clear pixel's colour matters as much as a solid one's.

const ROOT = 8;                 // bits looked up in one go; a longer code goes on to a second table
const LENGTH_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
// nearby pixels, nearest first, that a short distance code stands for: rows up in the high half, 8 - columns in the low
const NEAR = Uint8Array.from('1807171928062729161a262a38053739151b363a252b48044749141c353b464a242c58454b343c035759131d565a232d444c555b333d68026769121e666a222e545c434d656b323e78017779535d111f646c424e767a212f757b313f636d525e00747c414f1020626e30737d515f40727e616f50717f6070'.match(/../g), (h) => parseInt(h, 16));

class Bits {
    constructor(bytes) {
        // room to look past the end, so the last codes need no special case
        this.d = new Uint8Array(bytes.length + 8);
        this.d.set(bytes);
        this.p = 0;
        this.end = bytes.length * 8;
    }

    peek() {
        const { d, p } = this, b = p >>> 3;
        return (d[b] | d[b + 1] << 8 | d[b + 2] << 16 | d[b + 3] << 24) >>> (p & 7);     // 25 bits or more
    }

    read(n) {
        const v = this.peek() & ((1 << n) - 1);
        this.p += n;
        if (this.p > this.end) throw new Error('the image ends early');
        return v;
    }

    symbol(t) {
        const v = this.peek();
        let i = v & 255, e = t[i];
        if (e >>> 16 > ROOT) {
            i += (e & 0xffff) + ((v >>> ROOT) & ((1 << ((e >>> 16) - ROOT)) - 1));
            e = t[i];
            this.p += ROOT;
        }
        this.p += e >>> 16;
        return e & 0xffff;
    }
}

const nextKey = (key, len) => {
    let step = 1 << (len - 1);
    while (key & step) step >>= 1;
    return step ? (key & (step - 1)) + step : key;
};

// code lengths to a lookup table; each entry is bits to spend << 16 | symbol, or a way on to a second table
function codeTable(lengths) {
    const count = new Uint16Array(16), at = new Uint16Array(17);
    for (const l of lengths) count[l]++;
    for (let l = 1; l < 16; l++) at[l + 1] = at[l] + count[l];
    const used = at[16], sorted = new Uint16Array(used);
    for (let s = 0; s < lengths.length; s++) if (lengths[s]) sorted[at[lengths[s]]++] = s;
    if (used <= 1) return new Uint32Array(256).fill(used ? sorted[0] : 0);      // the only symbol costs no bits
    let table = new Uint32Array(256), start = 0, size = 256, low = -1, key = 0, n = 0;
    const put = (from, step, e) => { for (let i = from; i < start + size; i += step) table[i] = e; };
    for (let len = 1; len <= ROOT; len++) {
        for (let c = count[len]; c > 0; c--) { put(key, 1 << len, len << 16 | sorted[n++]); key = nextKey(key, len); }
    }
    for (let len = ROOT + 1; len < 16; len++) {
        for (; count[len] > 0; count[len]--) {
            if ((key & 255) !== low) {
                let bits = len, left = 1 << (len - ROOT);
                while (bits < 15) {
                    left -= count[bits];
                    if (left <= 0) break;
                    bits++;
                    left <<= 1;
                }
                start += size;
                size = 1 << (bits - ROOT);
                const more = new Uint32Array(start + size);
                more.set(table);
                table = more;
                low = key & 255;
                table[low] = bits << 16 | (start - low);
            }
            put(start + (key >>> ROOT), 1 << (len - ROOT), (len - ROOT) << 16 | sorted[n++]);
            key = nextKey(key, len);
        }
    }
    return table;
}

function readCode(bits, size) {
    const lengths = new Uint8Array(size);
    if (bits.read(1)) {
        const two = bits.read(1);
        lengths[bits.read(bits.read(1) ? 8 : 1)] = 1;
        if (two) lengths[bits.read(8)] = 1;
        return codeTable(lengths);
    }
    const first = new Uint8Array(19);
    for (let i = 0, n = 4 + bits.read(4); i < n; i++) first[LENGTH_ORDER[i]] = bits.read(3);
    const table = codeTable(first);
    let left = bits.read(1) ? 2 + bits.read(2 + 2 * bits.read(3)) : size, prev = 8;
    for (let s = 0; s < size && left > 0; left--) {
        const l = bits.symbol(table);
        if (l < 16) {
            lengths[s++] = l;
            if (l) prev = l;
        } else {
            const n = l === 16 ? 3 + bits.read(2) : l === 17 ? 3 + bits.read(3) : 11 + bits.read(7);
            if (s + n > size) throw new Error('a code runs over');
            if (l === 16) lengths.fill(prev, s, s + n);
            s += n;
        }
    }
    return codeTable(lengths);
}

const parts = (n, bits) => (n + (1 << bits) - 1) >>> bits;

// one coded image, as 0xAARRGGBB; `top` is the picture itself, which may use different codes in different places
function readPixels(bits, w, h, top) {
    const cacheBits = bits.read(1) ? bits.read(4) : 0;
    if (cacheBits > 11) throw new Error('bad colour cache');
    let zones = null, zoneBits = 0, zoneW = 0, groups = 1;
    if (top && bits.read(1)) {
        zoneBits = bits.read(3) + 2;
        zoneW = parts(w, zoneBits);
        zones = readPixels(bits, zoneW, parts(h, zoneBits), false);
        for (let i = 0; i < zones.length; i++) {
            zones[i] = (zones[i] >>> 8) & 0xffff;
            if (zones[i] >= groups) groups = zones[i] + 1;
        }
    }
    const codes = [];
    for (let g = 0; g < groups; g++) codes.push([280 + (cacheBits ? 1 << cacheBits : 0), 256, 256, 256, 40].map((size) => readCode(bits, size)));

    const out = new Uint32Array(w * h), cache = cacheBits ? new Uint32Array(1 << cacheBits) : null, shift = 32 - cacheBits;
    const far = (s) => {
        if (s < 4) return s + 1;
        const more = (s - 2) >> 1;
        return ((2 + (s & 1)) << more) + bits.read(more) + 1;
    };
    const zoneMask = zones ? (1 << zoneBits) - 1 : -1;
    let [green, red, blue, alpha, dist] = codes[0], x = 0, y = 0, i = 0;
    while (i < out.length) {
        if (zones && (x & zoneMask) === 0) [green, red, blue, alpha, dist] = codes[zones[(y >>> zoneBits) * zoneW + (x >>> zoneBits)]];
        const s = bits.symbol(green);
        if (s >= 256 && s < 280) {
            const n = far(s - 256), d = far(bits.symbol(dist));
            let back = d - 120;
            if (d <= 120) back = Math.max(1, (NEAR[d - 1] >> 4) * w + 8 - (NEAR[d - 1] & 15));
            if (back > i || i + n > out.length) throw new Error('a copy runs over');
            for (let k = 0; k < n; k++, i++) {
                const v = out[i] = out[i - back];
                if (cache) cache[Math.imul(0x1e35a7bd, v) >>> shift] = v;
            }
            x += n;
            while (x >= w) { x -= w; y++; }
            if (zones && (x & zoneMask) && i < out.length) [green, red, blue, alpha, dist] = codes[zones[(y >>> zoneBits) * zoneW + (x >>> zoneBits)]];
            continue;
        }
        let v;
        if (s < 256) {
            const r = bits.symbol(red), b = bits.symbol(blue);
            v = (bits.symbol(alpha) << 24 | r << 16 | s << 8 | b) >>> 0;
        } else v = cache[s - 280];
        if (cache) cache[Math.imul(0x1e35a7bd, v) >>> shift] = v;
        out[i++] = v;
        if (++x === w) { x = 0; y++; }
    }
    if (bits.p > bits.end) throw new Error('the image ends early');
    return out;
}

const add = (a, b) => (((a & 0xff00ff00) >>> 0) + ((b & 0xff00ff00) >>> 0) & 0xff00ff00 | (a & 0xff00ff) + (b & 0xff00ff) & 0xff00ff) >>> 0;
const mean = (a, b) => ((((a ^ b) & 0xfefefefe) >>> 1) + (a & b)) >>> 0;
const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
const each = (f) => (f(24) << 24 | f(16) << 16 | f(8) << 8 | f(0)) >>> 0;
const at = (v, s) => (v >>> s) & 255;
const away = (a, b) => Math.abs(at(a, 24) - at(b, 24)) + Math.abs(at(a, 16) - at(b, 16)) + Math.abs(at(a, 8) - at(b, 8)) + Math.abs(at(a, 0) - at(b, 0));

// what a pixel was expected to be, from its neighbours: left, above, above right, above left
const GUESS = [
    () => 0xff000000, (l) => l, (l, t) => t, (l, t, tr) => tr, (l, t, tr, tl) => tl,
    (l, t, tr) => mean(mean(l, tr), t), (l, t, tr, tl) => mean(l, tl), (l, t) => mean(l, t), (l, t, tr, tl) => mean(tl, t),
    (l, t, tr) => mean(t, tr), (l, t, tr, tl) => mean(mean(l, tl), mean(t, tr)),
    (l, t, tr, tl) => (away(l, tl) <= away(t, tl) ? t : l),
    (l, t, tr, tl) => each((s) => clamp(at(l, s) + at(t, s) - at(tl, s))),
    (l, t, tr, tl) => { const m = mean(l, t); return each((s) => clamp(at(m, s) + ((at(m, s) - at(tl, s)) / 2 | 0))); },
    () => 0xff000000, () => 0xff000000
];

const UNDO = [
    function predictor(px, w, h, { bits, data }) {
        const across = parts(w, bits);
        px[0] = add(px[0], 0xff000000);
        for (let x = 1; x < w; x++) px[x] = add(px[x], px[x - 1]);
        for (let y = 1, i = w; y < h; y++) {
            px[i] = add(px[i], px[i - w]);
            i++;
            for (let x = 1; x < w; x++, i++) {
                const guess = GUESS[(data[(y >>> bits) * across + (x >>> bits)] >>> 8) & 15];
                px[i] = add(px[i], guess(px[i - 1], px[i - w], px[i - w + 1], px[i - w - 1]));
            }
        }
        return px;
    },
    function colour(px, w, h, { bits, data }) {
        const across = parts(w, bits);
        for (let y = 0, i = 0; y < h; y++) {
            for (let x = 0; x < w; x++, i++) {
                const m = data[(y >>> bits) * across + (x >>> bits)], v = px[i], g = v << 16 >> 24;
                const r = (v >>> 16) + ((m << 24 >> 24) * g >> 5) & 255;
                const b = v + ((m << 16 >> 24) * g >> 5) + ((m << 8 >> 24) * (r << 24 >> 24) >> 5) & 255;
                px[i] = (v & 0xff00ff00 | r << 16 | b) >>> 0;
            }
        }
        return px;
    },
    function green(px) {
        for (let i = 0; i < px.length; i++) {
            const v = px[i], g = (v >>> 8) & 255;
            px[i] = (v & 0xff00ff00 | (v & 0xff00ff) + (g << 16 | g) & 0xff00ff) >>> 0;
        }
        return px;
    },
    function palette(px, w, h, { bits, data, width }) {
        const out = new Uint32Array(w * h), each = 8 >> bits, mask = (1 << each) - 1, sub = (1 << bits) - 1;
        for (let y = 0, i = 0; y < h; y++) {
            for (let x = 0; x < w; x++, i++) out[i] = data[(px[y * width + (x >>> bits)] >>> 8 + (x & sub) * each) & mask] ?? 0;
        }
        return out;
    }
];

// { width, height, data } with data as RGBA bytes, or null if this is not a lossless WebP
export function readWebP(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 20 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57454250) return null;
    let at = 12;
    while (at + 8 <= bytes.length && view.getUint32(at) !== 0x5650384c) at += 8 + view.getUint32(at + 4, true) + 1 & ~1;
    if (at + 8 > bytes.length) return null;
    const bits = new Bits(bytes.subarray(at + 8, at + 8 + view.getUint32(at + 4, true)));
    if (bits.read(8) !== 0x2f) return null;
    const width = bits.read(14) + 1, height = bits.read(14) + 1;
    bits.read(4);               // a hint that opacity is used, and the version
    const steps = [];
    let w = width;              // several palette pixels can share one coded pixel
    while (bits.read(1)) {
        const type = bits.read(2);
        if (steps.some((s) => s.type === type)) throw new Error('a step is given twice');
        const step = { type, w, bits: 0, data: null, width: w };
        if (type < 2) {
            step.bits = bits.read(3) + 2;
            step.data = readPixels(bits, parts(w, step.bits), parts(height, step.bits), false);
        } else if (type === 3) {
            const n = bits.read(8) + 1;
            step.bits = n <= 2 ? 3 : n <= 4 ? 2 : n <= 16 ? 1 : 0;
            step.data = readPixels(bits, n, 1, false);
            for (let i = 1; i < n; i++) step.data[i] = add(step.data[i], step.data[i - 1]);
            step.width = w = parts(w, step.bits);
        }
        steps.push(step);
    }
    let px = readPixels(bits, w, height, true);
    for (const step of steps.reverse()) px = UNDO[step.type](px, step.w, height, step);
    for (let i = 0; i < px.length; i++) px[i] = px[i] & 0xff00ff00 | px[i] >>> 16 & 255 | (px[i] & 255) << 16;
    return { width, height, data: new Uint8Array(px.buffer) };
}
