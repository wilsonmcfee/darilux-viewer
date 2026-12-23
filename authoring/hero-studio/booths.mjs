// The new vocal booths, which are built but not on the live site yet. Hero Studio and its preview show them
// from the pipeline's own web files, at the paths they will be published under, so a point authored here
// needs no change when they go live. Room bounds are looked up by the same paths (authoring/room-bounds).
//
// Once the live site has a booth at its path, the live one is used and its line here can go.

import { join } from 'node:path';

const SCENES = process.env.SCENES_DIR || 'C:/dev/darilux/pipeline/scenes/jftr';

// `start` is the view proposed in each scene.json; its fov there is vertical (87), and here it is across the
// wider side of the 4:3 window, as in studios.js.
export const BOOTHS = [
    { studio: 'a', path: 'splats/studio-a/booth-v2', start: { position: [-0.8, 1.6, -1.2], target: [0.8, 1.05, 0.9] }, fov: 103 },
    { studio: 'b', path: 'splats/studio-b/booth-v2', start: { position: [0.55, 1.55, -1.2], target: [-0.25, 1.05, 1] }, fov: 103 },
    { studio: 'c', path: 'splats/studio-c/booth-v3', start: { position: [0.55, 1.55, -1.2], target: [-0.25, 1.05, 1] }, fov: 103 }
].map((b) => ({ ...b, id: `${b.studio}-booth`, web: join(SCENES, `studio-${b.studio}-booth`, 'web') }));

const roomOf = ({ path, start, fov }) => ({
    id: 'booth', name: 'Vocal booth', src: `${path}/lod-meta.json`, srcMobile: `${path}/mobile.sog`, poster: `${path}/poster.webp`, start, fov
});

// Puts them into STUDIOS, in place. It also runs in the browser (see withBooths), so it stands on its own.
function addBooths(studios, booths) {
    const ofStudio = ['id', 'letter', 'name', 'status', 'placeholder'];
    for (const { studio, room } of booths) {
        const st = studios.find((s) => s.id === studio);
        if (!st) continue;
        if (!st.rooms) {        // one scan so far: it becomes the first room
            const main = { id: 'control', name: 'Control room' };
            for (const k of Object.keys(st)) if (!ofStudio.includes(k)) { main[k] = st[k]; delete st[k]; }
            st.rooms = [main];
        }
        const at = st.rooms.findIndex((r) => r.id === room.id);
        if (at < 0) st.rooms.push(room);
        else if (st.rooms[at].src !== room.src) st.rooms[at] = room;
    }
    return studios;
}
const list = BOOTHS.map((b) => ({ studio: b.studio, room: roomOf(b) }));

export const addTo = (studios) => addBooths(studios, structuredClone(list));
export const withBooths = (source) => `${source}\n// added by Hero Studio (booths.mjs): booths that are not live yet\n(${addBooths})(STUDIOS, ${JSON.stringify(list)});\n`;

// the booths the live site does not have yet, given its own STUDIOS
export const notLive = (studios) => BOOTHS.filter((b) => !studios.some((s) => s.rooms?.some((r) => r.src === `${b.path}/lod-meta.json`)));

// where a served path is on disk, or null if it is not one of theirs
export function boothFile(path) {
    const b = BOOTHS.find((q) => path.startsWith(`${q.path}/`));
    if (!b) return null;
    const rest = path.slice(b.path.length + 1);
    return rest === 'mobile.sog' ? join(b.web, 'mobile', 'scene.sog') : rest === 'poster.webp' ? join(b.web, rest) : join(b.web, 'desktop', rest);
}
