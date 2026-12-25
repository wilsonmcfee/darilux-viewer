// Pre-rendered rests. A tour point at rest is one short path, there and back round its subject, so what the
// lens makes of it can be photographed beforehand: every step of the way at 96 samples, played back as a clip.
// The visitor's graphics card then has a picture to show instead of the whole scan to draw seven times a frame.
//
// THE SCAN IS STILL THERE. A plate is only ever shown where it is exactly what the scan would show: on the
// authored view, swaying. The camera goes on moving by its own rules and the plate is looked up by where the
// camera is, so the two agree at every instant and either can take over from the other. Touch the view, zoom,
// or set off for another point, and it is the scan again (recapture.js does the hand-over).
//
// WHAT IS IN ONE. The mean of the lens samples, before the film look: the grade, glow, vignette and grain go on
// top as they do on a live frame, so regrading a point does not touch its plate. Its framing, arc, lens, light
// or scan do, and then the key below no longer matches and the point is drawn live until it is made again.
//
// THE FILE: a 4-byte length, that much JSON, then the coded frames end to end. The frames run in the order the
// sway takes them: from the authored view out to one end, back through to the other, and home.
//   { codec, w, h, n, lo, by, dir, sizes, at, keys }   n pictures from `lo` degrees, `by` apart; `sizes` of the
//   coded frames in decoding order, `at` the place in the loop each one shows, `keys` which stand alone

const AHEAD = 8;                // frames decoded before they are due
const LATE = 4;                 // frames off that will do while one is late

const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36); };

// everything a plate has baked into it
export function plateKey(scan, point, framing) {
    const { position, target, fov } = point.pose, { pivot, arc, speed, amplitude, mode, ease } = point.orbit ?? {};
    return hash(JSON.stringify([scan.src, position, target, fov, pivot, arc, speed, amplitude, mode, ease, scan.tour?.lens ?? 0, point.lens ?? 0, point.light ?? 0, point.unitsPerMetre ?? scan.unitsPerMetre ?? 1, framing]));
}

export class Plate {
    ready = false;
    failed = false;
    _queue = new Map();         // place in the loop -> decoded frame
    _fed = -1;                  // the last coded frame handed to the decoder
    _from = 0;                  // nothing before this place is wanted

    constructor(url) {
        this.url = url;
        this.settled = this._load().catch((err) => { this.failed = true; console.warn(`Studio viewer: no plate (${err.message}); the point is drawn live.`); });
    }

    static get possible() { return 'VideoDecoder' in window && !navigator.connection?.saveData; }

    // width over height: a window narrower than this shows more above and below than was photographed
    get aspect() { return this.meta.w / this.meta.h; }

    async _load() {
        const res = await fetch(this.url, { priority: 'low' });
        if (!res.ok) throw new Error(`${res.status} ${this.url}`);
        const data = await res.arrayBuffer(), size = new DataView(data).getUint32(0, true);
        const m = this.meta = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, size)));
        const config = this._config = { codec: m.codec, codedWidth: m.w, codedHeight: m.h, optimizeForLatency: false };
        if (!(await VideoDecoder.isConfigSupported(config)).supported) throw new Error(`cannot play ${m.codec}`);
        let at = 4 + size;
        this._coded = m.sizes.map((n) => { const part = new Uint8Array(data, at, n); at += n; return part; });
        this._keys = m.keys;
        this.loop = 2 * (m.n - 1);
        // the place in the loop where the authored view is, on the way out
        this._home = m.dir > 0 ? -m.lo / m.by : m.n - 1 + m.lo / m.by;
        this.ready = !this.failed;
    }

    // Where in the loop the camera is: `offset` degrees from the authored view, `heading` +1 or -1.
    _place(offset, heading) {
        const m = this.meta, last = m.n - 1, f = Math.min(last, Math.max(0, (offset - m.lo) / m.by));
        const out = m.dir > 0 ? f : last - f, away = heading === m.dir, home = Math.round(this._home);
        const p = away ? out - home : last - home + (last - out);
        return ((p % this.loop) + this.loop) % this.loop;
    }

    // The two pictures either side of where the camera is and how far it is from the first to the second, or
    // null while they are still being decoded. A clip already on the screen (`playing`) shows the nearest it has
    // after a stutter: going back to the scan would cost most just when the machine is short of time.
    at(offset, heading, playing = false) {
        if (!this.ready || this.failed) return null;
        const { lo, by, n } = this.meta;
        if (offset < lo - by || offset > lo + by * n) return null;
        const place = this._place(offset, heading), i = Math.floor(place), j = (i + 1) % this.loop;
        this._feed(i);
        const a = this._queue.get(i), b = this._queue.get(j);
        if (a && b) return { a, b, w: place - i };
        if (!playing) return null;
        let near = null, least = LATE;
        for (const [p, frame] of this._queue) {
            const off = Math.abs(((p - place + this.loop * 1.5) % this.loop) - this.loop / 2);
            if (off <= least) { least = off; near = frame; }
        }
        return near && { a: near, b: near, w: 0 };
    }

    // Get the decoder going for a view that is about to be shown.
    warm(offset = 0, heading = this.meta?.dir ?? 1) { if (this.ready && !this.failed) this._feed(Math.floor(this._place(offset, heading))); }

    _feed(i) {
        const ahead = (p) => (p - i + this.loop) % this.loop;       // how far past where the camera is
        for (const [p, frame] of this._queue) if (ahead(p) > AHEAD + 4) { frame.close(); this._queue.delete(p); }
        let key = i;                    // the last frame before it that stands alone
        while (!this._keys.includes(key)) key--;
        // how far the next frame to decode is past where the camera is, or short of it
        let lead = ahead((this._fed + 1) % this.loop);
        if (lead > this.loop / 2) lead -= this.loop;
        // run on to it from where the decoder is, unless that is past it already, or starting afresh is nearer
        if (this._fed < 0 || this._decoder?.state !== 'configured' || lead > AHEAD + 4 || -lead > i - key + 4) {
            this._decoder?.state === 'configured' ? this._decoder.reset() : (this._decoder = this._make());
            this._decoder.configure(this._config);
            this._flush();
            this._fed = key + this.loop - 1;
            lead = key - i;
        }
        this._from = i;
        // decoding order is within a few frames of showing order, so counting coded frames is near enough
        for (; lead <= AHEAD && this._decoder.decodeQueueSize <= 12; lead++) {
            const n = this._fed = (this._fed + 1) % this.loop;
            this._decoder.decode(new EncodedVideoChunk({ type: this._keys.includes(n) ? 'key' : 'delta', timestamp: this.meta.at[n], data: this._coded[n] }));
        }
    }

    _make() {
        return new VideoDecoder({
            output: (frame) => {
                const p = frame.timestamp, ahead = (p - this._from + this.loop) % this.loop;
                if (this._closed || ahead > AHEAD + 4) return frame.close();
                this._queue.get(p)?.close();
                this._queue.set(p, frame);
            },
            error: (err) => { this.failed = true; this._flush(); console.warn('Studio viewer: a plate stopped playing; the point is drawn live.', err); }
        });
    }

    _flush() { for (const f of this._queue.values()) f.close(); this._queue.clear(); }

    // let go of the decoder and its pictures; the file stays, for the next time
    rest() {
        this._flush();
        if (this._decoder && this._decoder.state !== 'closed') this._decoder.close();
        this._decoder = null;
        this._fed = -1;
    }

    close() { this._closed = true; this.failed = true; this.rest(); this._coded = null; }
}
