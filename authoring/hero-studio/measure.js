// Is the live lens telling the truth? Compares cheap lenses with a 256-sample one, on the point that is open.
// From the console:  (await import('/measure.js')).measure()
//
// The reference is the lens averaged over the whole aperture, which is what a real one does. Every candidate
// gets the same optics; only how it spends its samples differs. One sample is how
// public/js/dof.js works: all of the blur is done by widening splats. Scores are PSNR in dB on the picture as shown
// (higher is closer), over the whole frame and over the part that is out of focus.

const srgb = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

export async function measure({ lens = { fNumber: 2, isolation: 8, band: 0.12 }, reference = 256, samples = [3, 5, 7] } = {}) {
    const { stage, point } = window.heroStudio;
    const kept = { look: stage.look, showLook: stage.showLook, showLine: stage.showLine };
    while (stage._glide) await new Promise((r) => setTimeout(r, 50));
    stage.held = true;
    try {
        stage.showLook = true;
        stage.showLine = false;
        stage.look = { ...point().look, light: { on: false }, lens: { ...point().look.lens, focusShift: 0, blades: 0, squeeze: 1, highlights: 0, ...lens, on: true } };
        await new Promise((r) => setTimeout(r, 60));
        const shoot = async (n) => {
            stage.darkroom.restart();
            const set = stage._set(n);
            for (let i = 0; i < n; i++) {
                stage._render(set[i], n);
                stage.darkroom.add(stage.canvas, 0);
                if (i % 16 === 15) await new Promise((r) => setTimeout(r, 0));
            }
            const px = stage.darkroom.read(), out = new Float32Array((px.length / 4) * 3);
            for (let i = 0, o = 0; i < px.length; i += 4) { out[o++] = srgb(px[i]); out[o++] = srgb(px[i + 1]); out[o++] = srgb(px[i + 2]); }
            return out;
        };
        const best = await shoot(reference);
        stage.look.lens.on = false;
        const sharp = await shoot(1);
        stage.look.lens.on = true;
        // "out of focus" is wherever the reference differs from the sharp frame
        const soft = new Uint8Array(best.length / 3);
        let nSoft = 0;
        for (let i = 0; i < soft.length; i++) {
            const d = Math.abs(best[i * 3] - sharp[i * 3]) + Math.abs(best[i * 3 + 1] - sharp[i * 3 + 1]) + Math.abs(best[i * 3 + 2] - sharp[i * 3 + 2]);
            if (d > 0.06) { soft[i] = 1; nSoft++; }
        }
        const score = (a) => {
            let all = 0, part = 0, bias = 0;
            for (let i = 0; i < soft.length; i++) {
                let e = 0;
                for (let k = 0; k < 3; k++) { const d = a[i * 3 + k] - best[i * 3 + k]; e += d * d; if (soft[i]) bias += d; }
                all += e;
                if (soft[i]) part += e;
            }
            const db = (e, n) => Math.round(-100 * Math.log10(e / (n * 3))) / 10;
            return { all: db(all, soft.length), soft: db(part, Math.max(nSoft, 1)), bias: Math.round((bias / Math.max(nSoft * 3, 1)) * 2550) / 10 };
        };
        const out = { point: point().label, softShare: Math.round((100 * nSoft) / soft.length), noLens: score(sharp) };
        out['1 sample'] = score(await shoot(1));
        for (const n of samples) out[`${n} samples`] = score(await shoot(n));
        return out;
    } finally {
        Object.assign(stage, kept);
        stage.held = false;
        stage.touch();
    }
}
