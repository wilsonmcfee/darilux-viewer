#!/usr/bin/env node
/* Fail the build if any committed splat asset is SOG v3.
 *
 * Why this exists: splat-transform's --sog-version defaults to 3, and the
 * engine reads 2. Handed a v3 file it does not error — it misreads the means
 * encoding and the codebooks, and the scene renders as one enormous blob that
 * pins the GPU hard enough to drag the whole machine down. Nothing in the
 * console says why. Studio B shipped that way because every earlier asset was
 * encoded before the default flipped, so the trap had never been sprung.
 *
 * A silent wrong-version asset is worth a failed build, which is loud.
 *
 * Checks three shapes:
 *   public/**\/meta.json      SOG metadata, unpacked  -> version must be 2
 *   public/**\/*.sog          SOG zip                 -> inner meta.json must be 2
 *   public/**\/lod-meta.json  streamed-LOD index      -> SKIPPED: its own
 *                             schema, versioned separately (currently 1); the
 *                             SOG metas it points at are checked on their own.
 *
 * No dependencies: this has to run under a bare `npm ci` in CI.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { join, relative, basename } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const PUBLIC = join(ROOT, 'public');
const WANT = 2;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/* Pull one file out of a zip by name. Walks the central directory from the
 * end-of-central-directory record, so it does not depend on entry order. */
function readFromZip(buf, wanted) {
  const EOCD = 0x06054b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) {
    if (buf.readUInt32LE(i) === EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip (no end-of-central-directory)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);

  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory entry');
    const method = buf.readUInt16LE(p + 10);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('latin1', p + 46, p + 46 + nameLen);

    if (name === wanted) {
      // The local header repeats the name and extra fields, at its own lengths.
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const start = localOff + 30 + lNameLen + lExtraLen;
      const compSize = buf.readUInt32LE(p + 20);
      const raw = buf.subarray(start, start + compSize);
      return method === 0 ? raw : inflateRawSync(raw);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`no ${wanted} inside`);
}

const problems = [];
const checked = [];

for (const file of walk(PUBLIC)) {
  const name = basename(file);
  const rel = relative(ROOT, file).replace(/\\/g, '/');
  let version;

  try {
    if (name === 'lod-meta.json') continue;         // separate schema, see header
    else if (name === 'meta.json') version = JSON.parse(readFileSync(file, 'utf8')).version;
    else if (name.endsWith('.sog')) version = JSON.parse(readFromZip(readFileSync(file), 'meta.json')).version;
    else continue;
  } catch (err) {
    problems.push(`${rel}\n      could not read its SOG metadata: ${err.message}`);
    continue;
  }

  checked.push(rel);
  if (version !== WANT) {
    problems.push(
      `${rel}\n      is SOG v${version}; the engine reads v${WANT}. Re-encode with:\n` +
      `        splat-transform <in.ply> ... --sog-version ${WANT} ${rel.split('/').pop()}`,
    );
  }
}

if (problems.length) {
  console.error(`\n  SOG version check FAILED — ${problems.length} asset(s) the engine cannot read:\n`);
  for (const p of problems) console.error('    ' + p + '\n');
  console.error('  A v3 asset does not error at load. It renders as one huge blob and pins');
  console.error('  the GPU. See TEMPLATE.md, "Gotchas that cost real time".\n');
  process.exit(1);
}

console.log(`  SOG version check: ${checked.length} asset(s), all v${WANT}.`);
