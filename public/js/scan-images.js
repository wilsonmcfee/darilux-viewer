// Making sure a scan's images arrive as they were written.
//
// A scan packs its splats into WebP images. One of them holds a splat's colour with its opacity as the image's
// alpha, and the engine asks the browser to unpack it without touching either. Safari on an iPhone has been seen
// (2026-12-25) to multiply the colour by the opacity all the same. Every see-through splat then goes dark: walls,
// floors and ceilings turn to murk, edges stay lit, and the room looks like a skeleton of itself, with no error.
//
// So the viewer asks before it opens a room. One tiny image of a known colour goes through the engine exactly as a
// scan's images do and is read back from the graphics card. If it comes back the same, nothing is changed. If not,
// the images are unpacked by our own reader (webp-lossless.js) and handed to the engine as plain bytes.

import * as pc from 'playcanvas';
import { readWebP } from './webp-lossless.js';

// 8 x 8, every pixel 200 100 50 at an opacity of 64
const TEST = 'UklGRh4AAABXRUJQVlA4TBEAAAAvB8ABEAdQsiJXpkCBiOh/AAA=';
const COLOUR = [200, 100, 50, 64];
const PATIENCE = 4000;          // ms; no answer by then counts as a wrong one

// Resolves to true if this browser needed our own reader. Call it once, before the first scan is loaded.
export async function checkImages(app) {
    const engine = await comesBackRight(app).catch(() => false);
    if (!engine) app.loader.getHandler('texture').addParser(new ExactParser(app));
    return !engine;
}

async function comesBackRight(app) {
    const contents = Uint8Array.from(atob(TEST), (c) => c.charCodeAt(0));
    const asset = new pc.Asset('image-check.webp', 'texture', { url: 'image-check.webp', filename: 'image-check.webp', contents }, { mipmaps: false });
    try {
        const pixels = new Promise((resolve, reject) => {
            asset.once('load', () => resolve(asset.resource.read(0, 0, 8, 8, { immediate: true })));
            asset.once('error', reject);
            setTimeout(reject, PATIENCE, new Error('no answer'));
        });
        app.assets.add(asset);
        app.assets.load(asset);
        return (await pixels).every((v, i) => v === COLOUR[i & 3]);
    } finally {
        app.assets.remove(asset);
        asset.unload();
    }
}

// Stands in for the engine's own reader of .webp textures. The engine asks the newest parser first.
class ExactParser {
    constructor(app) {
        this.engine = app.loader.getHandler('texture').imgParser;
        this.waiting = new Map();
        this.next = 0;
        try {
            this.worker = new Worker(new URL('./webp-worker.js', import.meta.url), { type: 'module' });
            this.worker.onmessage = ({ data }) => this._answer(data);
            this.worker.onerror = () => this._withoutWorker();
        } catch { this.worker = null; }
    }

    canParse({ ext }) {
        return ext === 'webp';
    }

    load(url, callback, asset) {
        const read = (bytes) => this._read(bytes).then(
            // not a lossless WebP, so not a scan's: an ordinary picture is the engine's business
            (image) => (image ? callback(null, image) : this.engine.load(url, callback, asset)),
            (err) => callback(`Could not read ${url.original}: ${err.message}`));
        const contents = asset?.file?.contents;
        if (contents) { read(new Uint8Array(contents)); return; }
        const maxRetries = this.handler?.maxRetries ?? 0;
        pc.http.get(url.load, { cache: true, responseType: 'arraybuffer', retry: maxRetries > 0, maxRetries }, (err, data) => {
            if (err) callback(err);
            else read(new Uint8Array(data));
        });
    }

    open(url, image, device, options = {}) {
        if (!(image.data instanceof Uint8Array)) return this.engine.open(url, image, device, options);
        const texture = new pc.Texture(device, {
            name: url, width: image.width, height: image.height, format: pc.PIXELFORMAT_RGBA8, ...options, levels: [image.data]
        });
        // told to let go of a streamed scan's images, the engine closes those it unpacked itself but keeps bytes
        texture.releaseImageSources = () => {
            texture.releaseSourceAfterUpload = false;
            if (texture._levels) texture._levels[0] = null;
        };
        return texture;
    }

    // `bytes` is kept until the answer comes, in case the worker never starts
    _read(bytes) {
        if (!this.worker) return new Promise((resolve) => { resolve(readWebP(bytes)); });
        return new Promise((resolve, reject) => {
            const id = this.next++;
            this.waiting.set(id, { resolve, reject, bytes });
            this.worker.postMessage({ id, bytes });
        });
    }

    _answer({ id, image, error }) {
        const job = this.waiting.get(id);
        this.waiting.delete(id);
        if (error) job.reject(new Error(error));
        else job.resolve(image);
    }

    // the worker would not start: what it was given is read here instead
    _withoutWorker() {
        this.worker = null;
        const jobs = [...this.waiting.values()];
        this.waiting.clear();
        for (const { resolve, reject, bytes } of jobs) this._read(bytes).then(resolve, reject);
    }
}
