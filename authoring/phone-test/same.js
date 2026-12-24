// Is the look developed on the graphics device (public/js/look-gpu.js) the same picture as look.js makes? At each
// hero point, held still, both develop the same frames of the scan, one lens sample and then many; the answer is
// how far apart the two pictures are, in levels of 255. In the console of the phone page:
//
//   const { same } = await import('./phone-test/same.js');  await same()
import { byHand, enter } from './shoot.js';
import { land } from './cost.js';
import { Darkroom } from '../js/look.js';

const pixels = (canvas) => {
    const c = document.createElement('canvas');
    c.width = canvas.width; c.height = canvas.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, 0, 0);
    return ctx.getImageData(0, 0, c.width, c.height).data;
};

export async function same({ points = null, samples = [1, 24] } = {}) {
    Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
    const viewer = await enter(), r = viewer.recapture, out = [];
    viewer._fit();
    await new Promise((done) => setTimeout(done, 1200));
    const frame = byHand(viewer.app), gl = new Darkroom(document.createElement('canvas'));
    for (const node of document.querySelectorAll('.tour-node[data-point]')) {
        const name = node.textContent.trim();
        if (points && !points.includes(name)) continue;
        await land(viewer, frame, node);
        if (!r.engaged) { out.push({ name, look: false }); continue; }
        const gpu = r.darkroom, grade = r.film.grade, high = (r.shot?.lens?.highlights ?? 0) * r.openness;
        gl.resize(gpu.w, gpu.h);
        for (const n of samples) {
            for (const d of [gl, gpu]) { d.restart(); d.old = 0; }
            for (const p of r._points(n)) { r._aim(p, n); viewer.app.render(); gl.add(viewer.canvas, high); gpu.add(viewer.canvas, high); }
            // half of a held picture over it as well, the second time round
            if (n > 1) for (const d of [gl, gpu]) { d.hold(); d.restart(); d.add(viewer.canvas, high); d.old = 0.5; }
            const at = { centre: [0.4, 0.62], seed: 5 };
            gl.show(grade, at); gpu.show(grade, at);
            const a = pixels(gpu.canvas), b = pixels(gl.canvas);
            let most = 0, sum = 0, over = 0, light = 0;
            for (let i = 0; i < a.length; i++) if (i % 4 < 3) { const e = Math.abs(a[i] - b[i]); sum += e; light += b[i]; if (e > most) most = e; if (e > 2) over++; }
            const all = a.length * 0.75;
            out.push({ name, samples: n, most, mean: +(sum / all).toFixed(3), over2: +(100 * over / all).toFixed(3) + '%', bright: Math.round(light / all) });
        }
    }
    return { size: [viewer.canvas.width, viewer.canvas.height], kind: r.darkroom.constructor.name, out };
}
