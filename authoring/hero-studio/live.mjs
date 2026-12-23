// What this branch's viewer would be once it is merged with the live site, read out of git: the rooms, their
// scans and the page's own styles come from there, so authoring and preview follow a scan that went live a
// minute ago without this folder being touched, and without a copy of the scans on disk.

import { execFile } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HERE, '..', '..');
export const LIVE_REF = process.env.LIVE_REF || 'origin/main';
export const POINTS = process.env.POINTS_DIR || join(HERE, 'points');      // a test run keeps its own

export const git = (...args) => new Promise((resolve, reject) => {
    execFile('git', ['-C', REPO, ...args], { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, windowsHide: true },
        (err, out) => (err ? reject(err) : resolve(out)));
});
export const resolveRef = async (ref) => (await git('rev-parse', '--verify', `${ref}^{commit}`)).toString().trim();

// the tree of that merge; where the two disagree, the live site's own
let known = { key: '', tree: null };
export async function mergedTree() {
    const [head, live] = await Promise.all([resolveRef('HEAD'), resolveRef(LIVE_REF)]), key = `${head} ${live}`;
    if (known.key !== key) {
        const tree = await git('merge-tree', '--write-tree', head, live).then((o) => o.toString().split('\n')[0].trim(), () => live);
        known = { key, tree };
    }
    return known.tree;
}
export const mergedFile = async (path) => git('cat-file', 'blob', `${await mergedTree()}:public/${path}`);

export async function liveStudios() {
    const src = (await mergedFile('js/studios.js')).toString('utf8');
    return (await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`)).STUDIOS;
}

// every room somebody has saved points for, by the id the viewer files it under
export async function savedPoints() {
    const files = (await readdir(POINTS).catch(() => [])).filter((f) => /^studio-[a-z0-9-]+\.json$/.test(f));
    return Object.fromEntries(await Promise.all(files.map(async (f) => [f.slice(7, -5), JSON.parse(await readFile(join(POINTS, f), 'utf8'))])));
}
