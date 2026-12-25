// Is every image of every phone scan on the graphics card byte for byte as it was written? Reads them back in each
// room and compares with results/decode/truth.json (SHA-256 of each, made by decode.py). In the console:
//
//   const { exact } = await import('./phone-test/exact.js');  await exact()
//
// darken.js first, to try it in a browser that gets them wrong.
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), panel = document.getElementById('viewer-panel');
const ROOMS = ['studio-a', 'studio-a/booth', 'studio-b', 'studio-b/booth', 'studio-c', 'studio-c/booth', 'studio-d', 'studio-e'];
const PARTS = { means_l: 'means_l', means_u: 'means_u', quats: 'quats', scales: 'scales', sh0: 'sh0', sh_centroids: 'shN_centroids', sh_labels: 'shN_labels' };

export async function exact(rooms = ROOMS) {
    const truth = await (await fetch('phone-test/results/decode/truth.json')).json(), out = [];
    for (const room of rooms) {
        if (panel.dataset.state === 'inside') { panel.querySelector('[data-action="leave"]').click(); await wait(300); }
        location.hash = room;
        await wait(200);
        document.getElementById('viewer-gate').click();
        const began = performance.now();
        while (panel.dataset.state !== 'inside') { await wait(50); if (performance.now() - began > 30000) return [...out, `${room}: stuck, ${panel.dataset.state}`]; }
        const ms = Math.round(performance.now() - began), v = window.viewer, data = v.asset.resource.gsplatData ?? v.asset.resource;
        const url = v.asset.file.url.split('?')[0].split('/').slice(1).join('-').replace(/\.sog$/, ''), wrong = [];
        for (const [part, file] of Object.entries(PARTS)) {
            const t = data[part];
            if (!t) { wrong.push(`${file}: none`); continue; }
            const px = await t.read(0, 0, t.width, t.height, { immediate: true });
            const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', px))].map((b) => b.toString(16).padStart(2, '0')).join('');
            if (hash !== truth[`${url}-${file}`]) wrong.push(file);
        }
        out.push(`${room}: ${wrong.length ? `WRONG ${wrong}` : 'exact'} (${url}, in after ${ms} ms, ${v.deviceType}, own reader ${v.ownImages}, bytes kept ${Object.keys(PARTS).filter((p) => data[p]?._levels?.[0]).length})`);
    }
    return out;
}
