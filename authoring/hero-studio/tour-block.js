// A saved point, as the viewer reads it. No imports, so the page, its server and ship-points.mjs all make
// the same thing from the same points/<room>.json, and what is previewed is what ships.

export const r3 = (v) => Math.round(v * 1000) / 1000;
const vec = (v) => v.map(r3);
const flat = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Array.isArray(v) ? vec(v) : typeof v === 'number' ? r3(v) : v]));

// how far the pivot is from the camera, and how far along the way it looks: the lens focuses by the second
export function geometry(p) {
    const f = p.pose.target.map((v, k) => v - p.pose.position[k]), n = Math.hypot(...f), v = p.pivot.at.map((q, k) => q - p.pose.position[k]);
    return { radius: r3(Math.hypot(...v)), focusDepth: r3((v[0] * f[0] + v[1] * f[1] + v[2] * f[2]) / n) };
}

// One point of a room's `tour` block. `pose` and `orbit` are read by tour-controls.js, the rest by shotFor()
// in tour-mode.js, where each field is explained.
export function tourPoint(p, unitsPerMetre) {
    const { radius, focusDepth } = geometry(p), L = p.look.lens, u = unitsPerMetre || 1;
    const out = {
        label: p.label,
        pose: { position: vec(p.pose.position), target: vec(p.pose.target), fov: r3(p.pose.fov) },
        orbit: flat({ pivot: p.pivot.at, radius, arc: p.orbit.arc, speed: p.orbit.speed, mode: p.orbit.mode }),
        lens: !L.on ? false : flat({
            fNumber: L.fNumber, isolation: L.isolation, band: L.band, focus: focusDepth + L.focusShift * u, unitsPerMetre: u,
            highlights: L.highlights, blades: L.blades, squeeze: L.squeeze
        })
    };
    if (p.look.light.on) { const { on, ...light } = p.look.light; out.light = flat(light); }
    const grade = Object.fromEntries(Object.entries(p.look.grade).filter(([, v]) => v));
    if (Object.keys(grade).length) out.grade = flat(grade);
    out.arrive = flat(p.arrive);
    // a light's pool is in metres; with a lens the scale is already there
    if (out.light && !L.on && u !== 1) out.unitsPerMetre = r3(u);
    return out;
}

const text = (v) => Array.isArray(v) ? `[${v.map(text).join(', ')}]`
    : v && typeof v === 'object' ? `{ ${Object.entries(v).map(([k, w]) => `${k}: ${text(w)}`).join(', ')} }` : JSON.stringify(v);

// a tour block as source, one field to a line
export function blockText({ title, points }, pad = '') {
    const rows = points.map((p) => `${pad}        {\n${Object.entries(p).map(([k, v]) => `${pad}            ${k}: ${text(v)}`).join(',\n')}\n${pad}        }`);
    return `{\n${pad}    title: ${JSON.stringify(title)},\n${pad}    points: [\n${rows.join(',\n')}\n${pad}    ]\n${pad}}`;
}

// ---- tour-points.js, the file the viewer loads ----------------------------------------------------------

// where a room's words come from: the hero view a point was drafted from, by its label, or by its place in
// the list if it has none. The booth and the opening view have no hero, so they carry no words of their own.
function heroOf(point, scan, booth) {
    const i = Number(/^live-(\d+)$/.exec(point.id)?.[1] ?? 0) - 1;
    if (booth || i < 0 || !scan.heroes?.[i]) return undefined;
    return scan.heroes[i].label ?? i;
}

// saved: { 'a': <points/studio-a.json>, ... }, studios: STUDIOS from the live site
export function tourPoints(saved, studios) {
    const out = {};
    for (const st of studios) {
        for (const scan of st.rooms ?? [st]) {
            const main = !st.rooms || scan === st.rooms[0], id = main ? st.id : `${st.id}-${scan.id}`, file = saved[id];
            if (!file?.points?.length) continue;
            out[id] = {
                title: main ? `${st.name} · Tour` : `${st.name} · ${scan.name}`,
                points: file.points.map((p) => {
                    const { label, ...rest } = tourPoint(p, file.unitsPerMetre), hero = heroOf(p, scan, !main);
                    return { label, ...(hero === undefined ? {} : { hero }), ...rest };
                })
            };
        }
    }
    return out;
}

// the viewer file's own opening comment is kept, so there is one copy of it
export function tourPointsFile(current, blocks) {
    const at = current.indexOf('export const TOUR_POINTS');
    if (at < 0) throw new Error('tour-points.js has lost its TOUR_POINTS export');
    const rows = Object.entries(blocks).map(([id, b]) => `    ${JSON.stringify(id)}: ${blockText(b, '    ')}`);
    return `${current.slice(0, at)}export const TOUR_POINTS = {${rows.length ? `\n${rows.join(',\n')}\n` : ''}};\n`;
}
