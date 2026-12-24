// What each hero point costs the graphics card to draw, as a phone draws it while the camera sways: one lens
// sample a frame. In the console of the phone page, at a phone's size:
//
//   const { cost } = await import('./phone-test/cost.js');  await cost()
//
// `open` is the point's own lens wide open, `shut` the same view without it, both in milliseconds a frame on
// this machine. A phone's numbers are larger, but not by the same factor: what fills the screen many times over
// costs a phone far more than it costs a desktop card.
import { byHand, enter } from './shoot.js';

export async function timed(viewer, times = 40) {
    const queue = viewer.app.graphicsDevice.wgpu.queue;
    await queue.onSubmittedWorkDone();
    const t = performance.now();
    for (let i = 0; i < times; i++) viewer.app.render();
    await queue.onSubmittedWorkDone();
    return Math.round((performance.now() - t) / times * 100) / 100;
}

export async function land(viewer, frame, node) {
    const rig = viewer.rigs.tour;
    node.click();
    for (let n = 0, still = 0; n < 900 && still < 4; n++) {
        rig._idle = 0;
        await frame();
        const s = viewer.recapture.state;
        still = !rig.flying && !viewer.colour.owed && (!s.engaged || (!s.fading && (s.open === 1 || !viewer.recapture.shot?.lens))) ? still + 1 : 0;
    }
}

export async function cost({ density = 2 } = {}) {
    Object.defineProperty(window, 'devicePixelRatio', { value: density, configurable: true });
    const viewer = await enter(), panel = document.getElementById('viewer-panel');
    viewer._fit();
    await new Promise((r) => setTimeout(r, 1200));
    const frame = byHand(viewer.app), out = [], lens = viewer.recapture.lens;
    for (const node of panel.querySelectorAll('.tour-node[data-point]')) {
        await land(viewer, frame, node);
        const r = viewer.recapture, one = Object.assign([0, 0], { i: 0 });
        if (r.engaged) r._aim(one, 1);
        const open = await timed(viewer);
        const was = [...lens.params];
        lens.params.set([0, 1, 0, 0]); lens.write();
        const shut = await timed(viewer);
        lens.params.set(was); lens.write();
        out.push({ name: node.textContent.trim(), open, shut, lens: !!r.shot?.lens });
    }
    return { size: [viewer.canvas.width, viewer.canvas.height], url: viewer.asset.file.url.split('/').pop(), out };
}
