// Photographs a room's hero points exactly as a phone settles on them, for the compare page. In the console of the
// phone page, at a phone's size (?debug, and ?model=ultralight for the smaller scan):
//
//   const { shoot } = await import('./phone-test/shoot.js');  await shoot('b', '1m')
//
// Frames are stepped by hand, so it works in a tab nobody is looking at. The camera is held at each point's landing
// (no sway), the look is let develop to its last sample, and the pictures go to results/pictures.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const panel = document.getElementById('viewer-panel');

export function byHand(app) {
    cancelAnimationFrame(app.frameRequestId);
    app.requestAnimationFrame = () => {};
    let n = 0;
    return async (dt = 1 / 60) => {
        app.update(dt);
        if (app.autoRender || app.renderNextFrame) { app.renderNextFrame = false; app.render(); }
        app.fire('frameend');
        if (++n % 4 === 0) await app.graphicsDevice.wgpu?.queue.onSubmittedWorkDone();
    };
}

// what is on the glass: the darkroom's print over the scan while a look is on, else the scan
export const glass = (viewer) => { const p = viewer.recapture.photo; return p && !p.hidden ? p : viewer.canvas; };

export async function enter() {
    document.getElementById('viewer-gate').click();
    for (const t = performance.now(); panel.dataset.state !== 'inside';) { await wait(50); if (performance.now() - t > 30000) throw new Error(`stuck: ${panel.dataset.state}`); }
    return window.viewer;
}

export async function shoot(room, model, { points = null, save = true } = {}) {
    Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
    const viewer = await enter();
    viewer._fit();
    await wait(1500);
    const frame = byHand(viewer.app), rig = viewer.rigs.tour, out = [];
    const nodes = [...panel.querySelectorAll('.tour-node[data-point]')];
    // the opening point last: the camera has been swaying about it since the door opened, and only a flight lands it
    if (points?.length === 1 && points[0] === 'room') { nodes[1].click(); for (let k = 0; k < 90; k++) await frame(); }
    for (const [i, node] of [...nodes.entries()].sort(([a], [b]) => (a === 0) - (b === 0))) {
        const name = node.textContent.trim(), id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        if (points && !points.includes(id)) continue;
        node.click();
        let n = 0;
        for (let still = 0; n < 900 && still < 20; n++) {
            rig._idle = 0;
            await frame();
            const s = viewer.recapture.state, done = !rig.flying && !viewer.colour.owed && (!s.engaged || (s.developed && !s.fading && (s.open === 1 || !viewer.recapture.shot?.lens)));
            still = done ? still + 1 : 0;
        }
        const from = glass(viewer), pic = document.createElement('canvas');
        // a WebGPU canvas can only be read in the task that drew it
        if (from === viewer.canvas) { viewer.app.renderNextFrame = true; viewer.app.update(0); viewer.app.render(); }
        pic.width = from.width; pic.height = from.height;
        pic.getContext('2d').drawImage(from, 0, 0);
        const blob = await new Promise((r) => pic.toBlob(r, 'image/jpeg', 0.92));
        if (save) await fetch(`picture?name=${room}-${i}-${id}-${model}.jpg`, { method: 'POST', body: blob });
        const s = viewer.recapture.state;
        out.push({ name, frames: n, developed: s.developed, open: s.open, look: from !== viewer.canvas, size: [pic.width, pic.height], kb: Math.round(blob.size / 1024) });
    }
    return { url: viewer.asset.file.url, out };
}
