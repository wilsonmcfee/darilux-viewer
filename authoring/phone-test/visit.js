// A visit to a room on the phone layout, stepped by hand: in, to every point with its card, a card closed both
// ways, out again. Says what went wrong, if anything: a black picture, a look that jumps instead of easing, a
// camera that moved when a card closed. In the console of the phone page:
//
//   const { visit } = await import('./phone-test/visit.js');  await visit()
import { byHand, enter, glass } from './shoot.js';

const small = Object.assign(document.createElement('canvas'), { width: 40, height: 60 });
const ctx = small.getContext('2d', { willReadFrequently: true });
const look = (canvas) => { ctx.drawImage(canvas, 0, 0, 40, 60); return ctx.getImageData(0, 0, 40, 60).data; };
const mean = (d) => d.reduce((s, x, i) => (i % 4 < 3 ? s + x : s), 0) / (d.length * 0.75);
const apart = (a, b) => a.reduce((s, x, i) => (i % 4 < 3 ? s + Math.abs(x - b[i]) : s), 0) / (a.length * 0.75);

// `chip: false` makes the look the way the live site does, for comparison
export async function visit({ chip = true } = {}) {
    const errors = [], on = (e) => errors.push(e.message ?? String(e.reason));
    addEventListener('error', on); addEventListener('unhandledrejection', on);
    const viewer = await enter(), panel = document.getElementById('viewer-panel'), frame = byHand(viewer.app), device = viewer.app.graphicsDevice.wgpu;
    device?.addEventListener('uncapturederror', (e) => errors.push(e.error.message.slice(0, 200)));
    if (!chip) { const r = viewer.recapture; r.darkroom.destroy(); r.photo.remove(); r._outfit(false); r.touch(); }
    const out = [];
    for (let i = 0; i < 30; i++) await frame();
    for (const node of [...panel.querySelectorAll('.tour-node[data-point]')].slice(1)) {
        node.click();
        let last = null, darkest = 255, jump = 0;
        for (let n = 0; n < 330; n++) {
            await frame();
            const now = look(glass(viewer));                 // in the task that drew it
            darkest = Math.min(darkest, mean(now));
            if (last) jump = Math.max(jump, apart(now, last));
            last = now;
        }
        const card = panel.querySelector('.tour-sheet'), shown = card && getComputedStyle(card).visibility !== 'hidden' && card.offsetHeight > 0;
        const at = [...viewer.camera.getPosition().toArray?.() ?? []];
        (out.length % 2 ? card : card?.querySelector('button'))?.click();
        for (let n = 0; n < 20; n++) await frame();
        const here = [...viewer.camera.getPosition().toArray?.() ?? []];
        out.push({ point: node.textContent.trim(), card: !!shown, words: card?.querySelector('.tour-card-blurb')?.textContent ?? null, darkest: Math.round(darkest), jump: +jump.toFixed(1), moved: +Math.hypot(...here.map((x, i) => x - at[i])).toFixed(3), look: viewer.recapture.engaged, live: viewer.recapture.live });
    }
    // free roam: the menu, and what it calls each view
    panel.querySelector('.mode-switch').click();
    for (let n = 0; n < 60; n++) await frame();
    const nav = panel.querySelector('.heroes'), roam = [];
    for (let i = 0; i < nav.querySelectorAll('[data-hero]').length; i++) {
        nav.querySelector('.hero-menu').click();
        await new Promise((r) => setTimeout(r, 360));
        const view = nav.querySelector(`[data-hero="${i}"]`);
        view.click();
        for (let n = 0; n < 150; n++) await frame();
        const hero = panel.querySelector('.hero-card'), open = hero.classList.contains('is-open');
        roam.push({ name: view.textContent, folded: !nav.classList.contains('is-open'), card: open ? hero.querySelector('.hero-card-desc').textContent : null });
        if (open) hero.click();
    }
    panel.querySelector('[data-action="leave"]').click();
    const still = document.querySelector('.viewer-still');
    const left = still ? Math.round(mean(look(still))) : null;
    return { room: location.hash, scan: viewer._studio?.id, kind: viewer.recapture.darkroom?.constructor.name, sampleMs: +(viewer.recapture._work * 1000).toFixed(2), out, roam, stillBrightness: left, errors };
}
