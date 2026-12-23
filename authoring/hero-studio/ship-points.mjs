// Put the saved points into the viewer: points/<room>.json -> public/js/tour-points.js.
//
//   node authoring/hero-studio/ship-points.mjs            every room with saved points
//   node authoring/hero-studio/ship-points.mjs a c-booth  only these; the others stay as they are in the file
//   ... --check                                           say what would change, write nothing
//
// It writes one file in this folder. Nothing is live until that is committed, merged and pushed. A point
// whose scan has been replaced since it was saved is named, because its view may not fit the new one.

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LIVE_REF, REPO, git, liveStudios, resolveRef, savedPoints } from './live.mjs';
import { tourPoints, tourPointsFile } from './tour-block.js';
import { notLive } from './booths.mjs';

const args = process.argv.slice(2), check = args.includes('--check'), only = args.filter((a) => !a.startsWith('--')).map((a) => a.replace(/^studio-/, ''));
const FILE = join(REPO, 'public', 'js', 'tour-points.js');
const current = await readFile(FILE, 'utf8');
const { TOUR_POINTS: was } = await import(`data:text/javascript;base64,${Buffer.from(current).toString('base64')}`);
const [studios, saved, live] = await Promise.all([liveStudios(), savedPoints(), resolveRef(LIVE_REF)]);
// a booth's points wait for its scan: until that is live they would land on an older scan, or on nothing
for (const { id, path } of notLive(studios)) if (saved[id]) {
    delete saved[id];
    console.log(`studio-${id}: held back, its scan (${path}) is not on the live site yet`);
}
const made = tourPoints(saved, studios);

for (const id of only) if (!made[id]) { console.error(`studio-${id}: no saved points`); process.exitCode = 1; }
if (process.exitCode) process.exit();
const next = only.length ? { ...was, ...Object.fromEntries(only.map((id) => [id, made[id]])) } : { ...was, ...made };

const srcOf = (list, id) => { for (const s of list) for (const r of s.rooms ?? [s]) if ((!s.rooms || r === s.rooms[0] ? s.id : `${s.id}-${r.id}`) === id) return r.src; };
for (const [id, block] of Object.entries(next)) {
    if (!made[id] || (only.length && !only.includes(id))) continue;
    const from = saved[id].scanCommit, same = JSON.stringify(was[id]) === JSON.stringify(block);
    console.log(`studio-${id}: ${block.points.length} point${block.points.length === 1 ? '' : 's'}, saved ${saved[id].savedAt}${same ? ', already in the file' : ''}`);
    const src = srcOf(studios, id), folder = src.slice(0, src.lastIndexOf('/'));
    if (from && from !== live && (await git('diff', '--name-only', from, live, '--', `public/${folder}`).catch(() => '')).length) console.log('  its scan has changed since these points were saved: look at each one in Hero Studio before it ships');
}
const text = tourPointsFile(current, next);
if (text === current) console.log('Nothing to write.');
else if (check) console.log('Checked only; nothing written.');
else { await writeFile(FILE, text); console.log(`Wrote ${FILE}`); }
