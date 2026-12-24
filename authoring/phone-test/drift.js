// Does a frame ask for more the longer a room has been open? Counts what the page hands the graphics chip, and the
// time its own scripts take, in blocks of a few seconds. In the console of the phone page with the tab showing, before
// entering a room (?debug&mobile&plain, and &gl for WebGL2):
//
//   const { drift } = await import('./phone-test/drift.js');  await drift(40)
//
// Level numbers mean the page is not piling anything up, and a phone that slows down does so for its own reasons.
import { enter } from './shoot.js';

const COUNT = ['drawElements', 'drawElementsInstanced', 'drawArrays', 'drawArraysInstanced', 'texImage2D', 'texSubImage2D', 'bufferData', 'bufferSubData', 'createTexture', 'deleteTexture', 'createFramebuffer', 'readPixels', 'fenceSync', 'finish'];

export async function drift(seconds = 40, block = 5) {
    const calls = {}, bytes = { up: 0 };
    let copies = 0;
    const proto = WebGL2RenderingContext.prototype, own = {};
    for (const name of COUNT) {
        const was = own[name] = proto[name];
        proto[name] = function (...a) {
            calls[name] = (calls[name] ?? 0) + 1;
            for (const x of a) {
                if (ArrayBuffer.isView(x)) bytes.up += x.byteLength;
                else if (x instanceof HTMLCanvasElement) copies++;
            }
            return was.apply(this, a);
        };
    }
    try {
        const viewer = await enter(), app = viewer.app, out = [];
        let busy = 0, frames = 0, worst = 0, last = performance.now();
        const update = app.update, render = app.render;
        app.update = function (...a) { const t = performance.now(); update.apply(this, a); busy += performance.now() - t; const now = performance.now(); worst = Math.max(worst, now - last); last = now; frames++; };
        app.render = function (...a) { const t = performance.now(); render.apply(this, a); busy += performance.now() - t; };
        for (let s = 0; s < seconds; s += block) {
            for (const k of Object.keys(calls)) delete calls[k];
            bytes.up = copies = busy = frames = worst = 0;
            await new Promise((r) => setTimeout(r, block * 1000));
            const f = Math.max(frames, 1), per = Object.fromEntries(Object.entries(calls).map(([k, n]) => [k, Math.round((n / f) * 100) / 100]));
            out.push({ to: s + block, fps: Math.round(frames / block), ms: Math.round((busy / f) * 100) / 100, worst: Math.round(worst), upMB: Math.round((bytes.up / f / 1048576) * 100) / 100, copies: Math.round((copies / f) * 100) / 100, samples: viewer.recapture.live, ...per, heap: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1048576) });
        }
        app.update = update;
        app.render = render;
        return { device: viewer.deviceType, scan: viewer.asset.file.url, out };
    } finally {
        for (const name of COUNT) proto[name] = own[name];
    }
}
