// What a hero point IS here, where the first draft of it comes from, and how it goes back to studios.js.
//
// A point is stored in the viewer's own terms (pose, orbit, lens), so nothing is lost in translation and
// a script or another session can read points/<room>.json without this page. Lengths named *M or marked
// "metres" are metres; everything in pose, pivot and orbit is in the scan's own units, as in studios.js.

import { NEUTRAL } from './look.js';
import { blockText, r3, tourPoint } from './tour-block.js';

const DEG = Math.PI / 180;
export { r3 };
const near = (a, b, e = 0.002) => a.every((v, i) => Math.abs(v - b[i]) < e);

// Studio B is the one room whose scan is not in metres: 1 unit is about 2.92 m (studios.js says so, beside
// its `src`). A room named in NO_SCALE has no known scale, so its Scan judges one from its height.
const UNITS_PER_METRE = { b: 0.342 };
const NO_SCALE = new Set();

export const lensDefault = { on: false, fNumber: 2, isolation: 8, band: 0.12, focusShift: 0, highlights: 0.4, blades: 0, squeeze: 1 };
export const lightDefault = { on: false, room: 0.5, pool: 0.9, soft: 0.6, lift: 0.1, warmth: 0.3 };
export const orbitDefault = { mode: 'sway', arc: [-14, 14], speed: 3.5 };
export const arriveDefault = { fly: 2.1, rack: 1.1, from: 'far' };

// Looks to start from. Each is a whole look: choosing one replaces the last, and any slider after that is yours.
export const PRESETS = [
    { id: 'scan', name: 'As scanned', note: 'Everything sharp, nothing graded', lens: { on: false }, light: { on: false }, grade: {} },
    {
        id: 'showroom', name: 'Showroom', note: 'Clean and bright, soft behind the subject', hold: 1,
        lens: { on: true, fNumber: 2.4, isolation: 10, highlights: 0.4 }, light: { on: false },
        grade: { contrast: 0.1, saturation: 0.05, shoulder: 0.35, glow: 0.06, vignette: 0.28, sharpen: 0.3 }
    },
    {
        id: 'session', name: 'Late session', note: 'The room falls dark, the gear stays lit', hold: 1,
        lens: { on: true, fNumber: 2, isolation: 10, highlights: 0.6 }, light: { on: true, room: 0.24, pool: 0.45, soft: 0.32, lift: 0.12, warmth: 0.25 },
        grade: { contrast: 0.12, shadows: 0.12, shoulder: 0.5, split: 0.2, glow: 0.08, halation: 0.05, vignette: 0.45, grain: 0.12, sharpen: 0.28 }
    },
    {
        id: 'macro', name: 'Macro', note: 'A sliver of focus, big soft lights',
        hold: 0.35,
        lens: { on: true, fNumber: 1.4, isolation: 12, highlights: 0.85 }, light: { on: true, room: 0.62, pool: 0.5, soft: 0.5, lift: 0.05, warmth: 0.1 },
        grade: { contrast: 0.1, saturation: 0.04, shoulder: 0.45, glow: 0.08, vignette: 0.3, sharpen: 0.4 }
    },
    {
        id: 'film', name: 'Film still', note: 'Soft blacks, halation, grain, an oval lens',
        hold: 1,
        lens: { on: true, fNumber: 2, isolation: 10, highlights: 0.75, squeeze: 0.62 }, light: { on: true, room: 0.5, pool: 0.6, soft: 0.5, lift: 0.04, warmth: 0.15 },
        grade: { contrast: 0.16, saturation: -0.12, shoulder: 0.6, split: 0.45, fade: 0.5, glow: 0.1, halation: 0.18, vignette: 0.35, grain: 0.42, fringe: 0.22 }
    }
];

export function lookFrom(preset) {
    return {
        preset: preset.id,
        lens: { ...lensDefault, ...preset.lens },
        light: { ...lightDefault, ...preset.light },
        grade: { ...NEUTRAL, ...preset.grade }
    };
}

// ---- the rooms on the live site ------------------------------------------------------------------------

export function roomsFrom(studios, tourStudios) {
    const out = [];
    for (const st of studios) {
        for (const scan of st.rooms ?? [st]) {
            if (!scan.src || st.placeholder) continue;
            const id = st.rooms && scan.id !== st.rooms[0].id ? `${st.id}-${scan.id}` : st.id;
            const twin = tourStudios?.find((s) => s.id === st.id);
            const tourScan = twin?.rooms ? twin.rooms.find((r) => r.id === scan.id) : id === st.id ? twin : null;
            out.push({
                id, key: `studio-${id}`, name: st.rooms && scan.name && id !== st.id ? `${st.name} · ${scan.name}` : st.name, short: id === st.id ? st.letter : `${st.letter} ${scan.name}`,
                src: scan.src, rotation: scan.rotation, unitsPerMetre: NO_SCALE.has(id) ? null : UNITS_PER_METRE[id] ?? 1, metric: !NO_SCALE.has(id), booth: id !== st.id,
                start: scan.start, fov: scan.fov ?? 90, heroes: scan.heroes ?? [],
                // the points of a tour that has already been written for this room, wherever it lives
                tour: scan.tour ?? tourScan?.tour ?? null
            });
        }
    }
    return out;
}

const viewOf = (p) => {
    const d = p.target.map((v, k) => v - p.position[k]), n = Math.hypot(...d);
    return { yaw: Math.atan2(-d[0], -d[2]) / DEG, pitch: Math.atan2(d[1], Math.hypot(d[0], d[2])) / DEG, dir: d.map((v) => v / n), far: n };
};

// The first draft of a point: the view exactly as it is live, and a guess at its line. The guess is the
// tour's own pivot where that room has one and it stands on something, else wherever the middle of the view
// meets the scan.
export function seedPoints(room, scan) {
    // a vocal booth has one hero point, the booth itself: you come to it by clicking it in its studio
    const list = room.booth ? [{ label: 'Vocal booth', pose: room.start, room: true }] : [{ label: 'Room', pose: room.start, room: true }, ...room.heroes];
    return list.map((h, i) => {
        const pose = { position: [...h.pose.position], target: [...h.pose.target], fov: h.pose.fov ?? room.fov };
        const twin = room.tour?.points?.find((t) => near(t.pose.position, pose.position) && (h.room || near(t.pose.target, pose.target)));
        const v = viewOf(pose);
        let at = null;
        if (twin?.orbit?.pivot) at = [...twin.orbit.pivot];
        else if (twin?.orbit?.radius) {
            const yaw = (v.yaw - Math.atan((twin.orbit.aim ?? -1 / 3) * Math.tan((pose.fov * DEG) / 2)) / DEG) * DEG, flat = Math.cos(v.pitch * DEG) * twin.orbit.radius;
            at = [pose.position[0] - Math.sin(yaw) * flat, pose.position[1] + Math.sin(v.pitch * DEG) * twin.orbit.radius, pose.position[2] - Math.cos(yaw) * flat];
            // a tour radius can end in mid-air: a line there has nothing to be about
            const to = at.map((q, k) => q - pose.position[k]), R = Math.hypot(...to), hit = scan?.cast(pose.position, to.map((q) => q / R));
            if (hit && (hit.surface ?? hit.near) - R > 0.25 * room.unitsPerMetre) at = null;
        }
        if (!at) {
            const hit = scan?.cast(pose.position, v.dir), d = (hit?.surface ?? hit?.near ?? Math.min(v.far, 2 * room.unitsPerMetre)) + 0.04 * room.unitsPerMetre;
            at = pose.position.map((p, k) => p + v.dir[k] * d);
        }
        const o = twin?.orbit ?? {};
        return {
            id: `live-${i}`, live: i, label: h.label ?? twin?.label ?? `Point ${i}`,
            pose, pivot: { at: at.map(r3), set: false },
            orbit: { mode: o.mode ?? orbitDefault.mode, arc: [...(o.arc ?? orbitDefault.arc)], speed: o.speed ?? orbitDefault.speed },
            arrive: { ...arriveDefault }, look: lookFrom(PRESETS[0])
        };
    });
}

// Saved points over the live ones: what was authored wins, what is new on the live site is added, and a
// live view that has changed underneath an authored point is reported instead of silently replaced.
const filled = (p) => ({
    ...structuredClone(p),
    orbit: { ...orbitDefault, ...p.orbit }, arrive: { ...arriveDefault, ...p.arrive },
    look: { preset: p.look?.preset, lens: { ...lensDefault, ...p.look?.lens }, light: { ...lightDefault, ...p.look?.light }, grade: { ...NEUTRAL, ...p.look?.grade } }
});

export function mergePoints(saved, seeded) {
    if (!saved?.points?.length) return { points: seeded, changed: [] };
    const changed = [];
    const points = saved.points.map((p) => {
        const s = seeded.find((q) => q.id === p.id);
        if (s && p.livePose && (!near(p.livePose.position, s.pose.position) || !near(p.livePose.target, s.pose.target))) changed.push(p.label);
        return filled(p);
    });
    const removed = new Set(saved.removed ?? []);
    for (const s of seeded) if (!points.some((p) => p.id === s.id) && !removed.has(s.id)) points.push(s);
    return { points, changed };
}

// The points that were taken out of a room, whole. One that is only named in `removed` comes back as the live site has it.
export function binOf(saved, seeded) {
    const bin = (saved?.bin ?? []).filter((p) => !saved.points?.some((q) => q.id === p.id)).map(filled);
    for (const id of saved?.removed ?? []) {
        const s = seeded.find((q) => q.id === id);
        if (s && !bin.some((p) => p.id === id) && !saved.points?.some((p) => p.id === id)) bin.push({ ...structuredClone(s), place: s.live });
    }
    return bin;
}

// ---- back to studios.js --------------------------------------------------------------------------------

// The room's `tour` block as source. It can be pasted into studios.js, though it need not be: ship-points.mjs
// writes every saved room into the viewer (public/js/tour-points.js) from the same function.
export function tourBlock(room, points) {
    const block = { title: `${room.name} · Tour`, points: points.map((p) => tourPoint(p, room.unitsPerMetre)) };
    return `// ${room.name}, authored in Hero Studio ${new Date().toISOString().slice(0, 10)}\ntour: ${blockText(block)}`;
}
