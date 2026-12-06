/* ============================================================================
   pose-bench.js — author camera poses and hero points IN the running viewer.
   ----------------------------------------------------------------------------
   WHY THIS EXISTS. A pose only means anything against the rendered scene, and
   the old loop — fly, __logPose() in devtools, copy the object, paste it into
   studios.js, reload — loses every framing the moment the tab reloads and never
   shows you the SET you have authored. Both of Studio B's shipped breakages came
   from reasoning about coordinates instead of looking at the viewer. This is the
   looking.

   WHERE IT LIVES, AND WHY IT IS NOT IN public/. The front page has no build
   step: everything in public/ is copied into dist/ untouched, so a tool parked
   there would be published with the site. This file sits OUTSIDE public/, which
   means Vite's dev server serves it (the project root is the dev root) and
   `vite build` never sees it. The gated dynamic import in public/js/main.js
   therefore resolves under `npm run dev` and 404s — caught, one console line —
   anywhere else. Same bargain the Vite app strikes by tree-shaking
   src/core/authoring.ts out of a production bundle; `lab.html` is the same idea
   one level up. Nothing here ships, and the styles are injected from this module
   rather than added to site.css for the same reason.

   WHAT IT AUTHORS. A studio record's `start`, its `fov`, and its `heroes` —
   `{ label?, caption?, icon?, description?, pose: { position, target, fov? } }`.
   Per-hero `pose.fov` is new: a hero's framing is as much the field of view as
   the position, and viewer.js eases it along the fly-in (see its flyTo).

   HOW THE DRAFT WORKS. Two tiers, as in the Studio B depth-of-field bench:
   studios.js is the committed set, localStorage is the working draft on top of
   it. The draft wins while it exists, Copy hands you the block to paste back,
   Revert throws it away. The draft is the whole point — a scan is tens of MB and
   losing a morning's framings to a stray reload stops you authoring.

   The bench writes its draft straight onto the live studio record, so the
   window's own hero buttons, the 1-9 keys and the hero cards all exercise what
   you are authoring rather than what shipped.
   ========================================================================== */

const STORE = 'darilux-pose-bench';
const ICONS = ['', 'speaker'];          // '' = no icon; must match main.js's ICONS
const FOV_MIN = 30;
const FOV_MAX = 120;
const DP = 3;                            // decimals, matching __logPose()

const round = (n) => Math.round(n * 10 ** DP) / 10 ** DP;
const vec = (v) => `[${v.map(round).join(', ')}]`;
const el = (tag, cls, html) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html !== undefined) n.innerHTML = html;
    return n;
};

/* ---------------------------------------------------------------------------
   mountPoseBench({ panel, getViewer, getRoom, applyDraft })

   panel       the viewer surface (#viewer-panel) — for the capture hotkey
   getViewer   () => the live Viewer, or null before one exists
   getRoom     () => the scan record being shown ({ id, start, fov, heroes, ... })
   applyDraft  (draft) => write start / fov / heroes onto the live record and
               re-render the window's hero nav
   ------------------------------------------------------------------------ */
export function mountPoseBench({ panel, getViewer, getRoom, applyDraft }) {
    injectStyles();

    const root = el('aside', 'pb');
    root.innerHTML = `
      <header class="pb-head">
        <h2>Pose bench</h2>
        <button type="button" class="pb-fold" title="Collapse">–</button>
      </header>
      <div class="pb-body">
        <p class="pb-room"></p>

        <section class="pb-sec">
          <h3>Start <span class="pb-dim">— where the visitor lands</span></h3>
          <div class="pb-rowbtns">
            <button type="button" data-act="fly-start">Fly here</button>
            <button type="button" data-act="grab-start">Capture view</button>
          </div>
        </section>

        <section class="pb-sec">
          <h3>Editing <span class="pb-dim pb-sel-for"></span></h3>
          <div class="pb-nums"></div>
          <div class="pb-fovrow">
            <label>fov</label>
            <input type="range" class="pb-fov" min="${FOV_MIN}" max="${FOV_MAX}" step="1">
            <output class="pb-fovv"></output>
          </div>
          <p class="pb-dim pb-fov-for"></p>
          <button type="button" data-act="fov-clear" class="pb-ghost" hidden>
            Drop this hero's fov (use the studio's)
          </button>
        </section>

        <section class="pb-sec">
          <h3>Hero points <span class="pb-dim">— keys 1–9</span></h3>
          <ol class="pb-heroes"></ol>
          <button type="button" data-act="add">+ Capture this view as a hero</button>
        </section>

        <section class="pb-sec pb-mapsec">
          <h3>Plan <span class="pb-dim">— top down, click to fly</span></h3>
          <canvas class="pb-map" width="500" height="340"></canvas>
        </section>

        <div class="pb-out">
          <button type="button" data-act="copy" class="pb-primary">Copy studios.js block</button>
          <button type="button" data-act="revert" class="pb-ghost">Revert to the committed set</button>
        </div>
        <p class="pb-hint">
          <kbd>C</kbd> captures a hero without leaving the mouse look.
          <kbd>Esc</kbd> hands the cursor back so you can reach this panel.
          Edits live in this browser until you paste the block into
          <code>public/js/studios.js</code>.
        </p>
      </div>`;
    document.body.appendChild(root);
    document.documentElement.classList.add('pb-on');

    const q = (sel) => root.querySelector(sel);
    const heroList = q('.pb-heroes');
    const fovSlider = q('.pb-fov');
    const fovOut = q('.pb-fovv');
    const fovFor = q('.pb-fov-for');
    const selFor = q('.pb-sel-for');
    const nums = q('.pb-nums');
    const fovClear = q('[data-act="fov-clear"]');
    const map = q('.pb-map');

    /* The record under the cursor: -1 is `start`, 0..n a hero. Selection is what
       the fov slider and the number fields edit, and it follows every fly. */
    let sel = -1;
    let draft = null;
    let key = null;                 // the scan record's id, so a room change re-seeds
    let openHero = -1;              // which hero has its copy fields expanded
    /* The config as it is committed in studios.js, captured the first time each
       scan is seen — the bench writes its draft onto the live record, so by the
       time Revert is pressed the record no longer remembers what shipped. */
    const committedByKey = new Map();

    // ---- draft storage ---------------------------------------------------
    const storeKey = () => `${STORE}:${key}`;

    function save() {
        try {
            localStorage.setItem(storeKey(), JSON.stringify(draft));
        } catch {
            /* private window or full storage; the draft still works this session */
        }
        applyDraft?.(draft);
        render();
    }

    /* Seed from the committed record, then let any draft for this scan win. A
       draft is only trusted if it parses into the shape we wrote. */
    function seed(record) {
        key = record.id;
        if (!committedByKey.has(key)) {
            committedByKey.set(key, {
                start: clonePose(record.start) ?? { position: [0, 0, 0], target: [0, 0, -1] },
                fov: record.fov ?? 90,
                heroes: (record.heroes ?? []).map(cloneHero),
            });
        }
        const committed = committedByKey.get(key);
        let stored = null;
        try {
            stored = JSON.parse(localStorage.getItem(storeKey()));
        } catch {
            stored = null;
        }
        draft = stored && stored.start && Array.isArray(stored.heroes)
            ? { start: clonePose(stored.start), fov: stored.fov ?? committed.fov, heroes: stored.heroes.map(cloneHero) }
            : { start: clonePose(committed.start), fov: committed.fov, heroes: committed.heroes.map(cloneHero) };
        sel = -1;
        openHero = -1;
        applyDraft?.(draft);
        render();
    }

    const clonePose = (p) => (p ? { position: [...p.position], target: [...p.target], ...(p.fov ? { fov: p.fov } : {}) } : null);
    const cloneHero = (h) => ({
        label: h.label ?? '',
        caption: h.caption ?? '',
        icon: h.icon ?? '',
        description: h.description ?? '',
        pose: clonePose(h.pose),
    });

    // ---- the thing being edited ------------------------------------------
    const current = () => (sel < 0 ? draft.start : draft.heroes[sel]?.pose) ?? draft.start;

    function selectAndFly(i) {
        sel = i;
        const v = getViewer();
        const pose = current();
        if (v && pose) v.flyTo(sel < 0 ? { ...pose, fov: draft.fov } : pose);
        render();
    }

    function capture(into) {
        const v = getViewer();
        if (!v) return null;
        const p = v.getPose();
        const pose = { position: p.position, target: p.target };
        if (into === 'start') {
            draft.start = pose;
            draft.fov = p.fov;              // the studio's fov IS the start's fov
            sel = -1;
        } else if (into >= 0) {
            // Re-capture keeps the copy and any authored fov: you are fixing the
            // framing, not throwing away the words.
            const keepFov = draft.heroes[into].pose?.fov;
            draft.heroes[into].pose = keepFov ? { ...pose, fov: keepFov } : pose;
            sel = into;
        } else {
            // A new hero carries the fov it was framed at only when that differs
            // from the studio's — an unnecessary field is noise in the config.
            if (p.fov !== draft.fov) pose.fov = p.fov;
            draft.heroes.push({ label: '', caption: '', icon: '', description: '', pose });
            sel = draft.heroes.length - 1;
            openHero = sel;
        }
        save();
        return sel;
    }

    // ---- render ----------------------------------------------------------
    function render() {
        if (!draft) return;
        q('.pb-room').textContent = `${key} · ${draft.heroes.length} hero${draft.heroes.length === 1 ? '' : 'es'}`;

        // fov: the studio's when `start` is selected, the hero's own otherwise
        const hero = sel >= 0 ? draft.heroes[sel] : null;
        const live = hero ? (hero.pose.fov ?? draft.fov) : draft.fov;
        fovSlider.value = String(Math.round(live));
        fovOut.textContent = `${Math.round(live)}°`;
        fovFor.textContent = hero
            ? (hero.pose.fov
                ? `This hero's own framing. The studio's is ${Math.round(draft.fov)}°.`
                : `The studio default — drag to give hero ${sel + 1} a framing of its own.`)
            : 'The studio default, and the framing the visitor lands on.';
        fovClear.hidden = !(hero && hero.pose.fov);
        selFor.textContent = hero
            ? `— hero ${sel + 1}${hero.label ? ` · ${hero.label}` : ''}`
            : '— start';

        renderNums();
        renderHeroes();
        drawMap();
    }

    /* Numbers as well as flying: a framing is often one axis away from right —
       level the target's y, drop the eye 10 cm — and hunting that with a mouse
       is slower than typing it. Edits jump the camera so the view follows the
       keystroke. */
    function renderNums() {
        const host = nums;
        const pose = current();
        if (!pose) return;
        if (host.dataset.built !== 'yes') {
            host.innerHTML = ['position', 'target'].map((which) => `
                <div class="pb-num">
                  <label>${which === 'position' ? 'pos' : 'tgt'}</label>
                  ${['x', 'y', 'z'].map((ax, i) =>
                      `<input type="number" step="0.05" data-which="${which}" data-i="${i}" aria-label="${which} ${ax}">`).join('')}
                </div>`).join('');
            host.dataset.built = 'yes';
            host.addEventListener('input', (e) => {
                const inp = e.target.closest('input[data-which]');
                if (!inp) return;
                const p = current();
                const v = Number(inp.value);
                if (!Number.isFinite(v)) return;
                p[inp.dataset.which][Number(inp.dataset.i)] = v;
                getViewer()?.jumpTo(sel < 0 ? { ...p, fov: draft.fov } : p);
                // Save without re-rendering: rebuilding the inputs mid-type would
                // take the caret with it.
                try {
                    localStorage.setItem(storeKey(), JSON.stringify(draft));
                } catch { /* see save() */ }
                applyDraft?.(draft);
                drawMap();
            });
        }
        for (const inp of host.querySelectorAll('input[data-which]')) {
            if (document.activeElement === inp) continue;   // don't fight the caret
            inp.value = String(round(pose[inp.dataset.which][Number(inp.dataset.i)]));
        }
    }

    function renderHeroes() {
        heroList.textContent = '';
        draft.heroes.forEach((h, i) => {
            const li = el('li', `pb-hero${i === sel ? ' is-sel' : ''}${i === openHero ? ' is-open' : ''}`);
            const n = String(i + 1).padStart(2, '0');
            li.appendChild(el('div', 'pb-herohead', `
                <button type="button" class="pb-fly" data-hero="${i}">
                  <span class="pb-n">${n}</span>
                  <span class="pb-label"></span>
                  ${h.pose.fov ? `<span class="pb-tag">${Math.round(h.pose.fov)}°</span>` : ''}
                </button>
                <button type="button" class="pb-ico" data-grab="${i}" title="Re-capture from this view">⟳</button>
                <button type="button" class="pb-ico" data-up="${i}" title="Move up" ${i === 0 ? 'disabled' : ''}>↑</button>
                <button type="button" class="pb-ico" data-down="${i}" title="Move down" ${i === draft.heroes.length - 1 ? 'disabled' : ''}>↓</button>
                <button type="button" class="pb-ico pb-del" data-del="${i}" title="Delete">✕</button>
                <button type="button" class="pb-ico" data-edit="${i}" title="Copy fields">${i === openHero ? '▴' : '▾'}</button>`));
            // Labels are visitor copy: set as text, never as markup (main.js does
            // the same when it builds the real nav).
            li.querySelector('.pb-label').textContent = h.label || 'Untitled';

            if (i === openHero) {
                const f = el('div', 'pb-fields');
                f.innerHTML = `
                  <label>Label <input data-f="label" type="text" placeholder="Dolby Atmos Monitors"></label>
                  <label>Caption <input data-f="caption" type="text" placeholder="PMC 6-2 · Immersive monitoring"></label>
                  <label>Icon <select data-f="icon">${ICONS.map((ic) =>
                      `<option value="${ic}">${ic || '— none —'}</option>`).join('')}</select></label>
                  <label>Description <textarea data-f="description" rows="4"
                      placeholder="Leave empty for a hero view with no card."></textarea></label>`;
                f.querySelector('[data-f="label"]').value = h.label ?? '';
                f.querySelector('[data-f="caption"]').value = h.caption ?? '';
                f.querySelector('[data-f="icon"]').value = h.icon ?? '';
                f.querySelector('[data-f="description"]').value = h.description ?? '';
                f.addEventListener('input', (e) => {
                    const t = e.target.closest('[data-f]');
                    if (!t) return;
                    h[t.dataset.f] = t.value;
                    // As with the number fields: persist without a re-render, or
                    // the textarea loses the caret on every keystroke.
                    try {
                        localStorage.setItem(storeKey(), JSON.stringify(draft));
                    } catch { /* see save() */ }
                    applyDraft?.(draft);
                    if (t.dataset.f === 'label') li.querySelector('.pb-label').textContent = t.value || 'Untitled';
                });
                li.appendChild(f);
            }
            heroList.appendChild(li);
        });
    }

    /* A plan view of the set. Not decoration: hero points read as a list of
       numbers and as a shape, and only the shape tells you three of them are
       stacked in one corner of the room. Auto-fits to whatever has been
       authored plus the live camera, so it needs no scene knowledge. */
    function drawMap() {
        const g = map.getContext('2d');
        const W = map.width, H = map.height;
        g.clearRect(0, 0, W, H);
        const v = getViewer();
        const here = v?.getPose() ?? null;
        const pts = [draft.start, ...draft.heroes.map((h) => h.pose)].filter(Boolean);
        const all = [...pts.flatMap((p) => [p.position, p.target]), ...(here ? [here.position] : [])];
        if (!all.length) return;

        const xs = all.map((p) => p[0]), zs = all.map((p) => p[2]);
        const pad = 0.6;
        let x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad;
        let z0 = Math.min(...zs) - pad, z1 = Math.max(...zs) + pad;
        // Keep it square-ish so the room's proportions are not a lie.
        const s = Math.min((W - 24) / Math.max(x1 - x0, 1e-3), (H - 24) / Math.max(z1 - z0, 1e-3));
        const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
        // +x right, +z DOWN: the plan is read from above with -z (the default
        // facing) pointing away from you, which is how the poses were flown.
        const toPx = (p) => [W / 2 + (p[0] - cx) * s, H / 2 + (p[2] - cz) * s];
        map._hit = { toPx, pts };

        g.strokeStyle = 'rgba(239,234,226,.1)';
        g.lineWidth = 1;
        g.strokeRect(.5, .5, W - 1, H - 1);

        const arrow = (pose, fill, label, on) => {
            const [px, py] = toPx(pose.position);
            const [tx, ty] = toPx(pose.target);
            const a = Math.atan2(ty - py, tx - px);
            g.strokeStyle = fill;
            g.globalAlpha = on ? 1 : .55;
            g.beginPath();
            g.moveTo(px, py);
            g.lineTo(px + Math.cos(a) * 26, py + Math.sin(a) * 26);
            g.lineWidth = on ? 2 : 1.25;
            g.stroke();
            g.fillStyle = fill;
            g.beginPath();
            g.arc(px, py, on ? 6 : 4.5, 0, Math.PI * 2);
            g.fill();
            if (label) {
                g.fillStyle = '#14100c';
                g.font = '600 9px Inter, sans-serif';
                g.textAlign = 'center';
                g.textBaseline = 'middle';
                g.fillText(label, px, py + .5);
            }
            g.globalAlpha = 1;
        };

        if (here) arrow(here, 'rgba(239,234,226,.38)', '', false);
        arrow(draft.start, '#e8c37a', 'S', sel === -1);
        draft.heroes.forEach((h, i) => arrow(h.pose, '#b8392e', String(i + 1), i === sel));
    }

    map.addEventListener('click', (e) => {
        const hit = map._hit;
        if (!hit) return;
        const r = map.getBoundingClientRect();
        const mx = (e.clientX - r.left) * (map.width / r.width);
        const my = (e.clientY - r.top) * (map.height / r.height);
        let best = null, bestD = 18;
        hit.pts.forEach((p, i) => {
            const [px, py] = hit.toPx(p.position);
            const d = Math.hypot(mx - px, my - py);
            if (d < bestD) { bestD = d; best = i - 1; }   // index 0 is `start` (-1)
        });
        if (best !== null) selectAndFly(best);
    });

    // ---- the paste-ready block -------------------------------------------
    /* studios.js style: four-space indent, single quotes, backticks for the long
       description (which is how the committed Studio E hero is written). Only
       fields that carry something are emitted — an empty `caption: ''` is a field
       the next reader has to decide about. */
    function block() {
        const i4 = '        ';
        const i8 = '            ';
        const lines = [];
        lines.push(`${i4}start: { position: ${vec(draft.start.position)}, target: ${vec(draft.start.target)} },`);
        lines.push(`${i4}fov: ${Math.round(draft.fov)},`);
        if (!draft.heroes.length) return lines.join('\n') + '\n';
        lines.push(`${i4}heroes: [`);
        draft.heroes.forEach((h, i) => {
            const body = [];
            if (h.label?.trim()) body.push(`${i8}    label: ${str(h.label)},`);
            if (h.caption?.trim()) body.push(`${i8}    caption: ${str(h.caption)},`);
            if (h.icon?.trim()) body.push(`${i8}    icon: ${str(h.icon)},`);
            if (h.description?.trim()) body.push(`${i8}    description: ${tpl(h.description)},`);
            const p = h.pose;
            const fov = p.fov ? `, fov: ${Math.round(p.fov)}` : '';
            body.push(`${i8}    pose: { position: ${vec(p.position)}, target: ${vec(p.target)}${fov} }`);
            lines.push(`${i8}{`);
            lines.push(...body);
            lines.push(`${i8}}${i < draft.heroes.length - 1 ? ',' : ''}`);
        });
        lines.push(`${i4}],`);
        return lines.join('\n') + '\n';
    }

    const str = (v) => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, ' ')}'`;
    // A template literal has exactly two escapes that matter, and `${` is the one
    // people forget: an unescaped one in a description is a syntax error in the
    // config, three files away from where it was typed.
    const tpl = (v) => '`' + v.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${') + '`';

    async function copyBlock(btn) {
        const text = block();
        let ok = true;
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            ok = false;
            console.log('Pose bench — copy blocked, paste from here:\n' + text);
        }
        const was = btn.textContent;
        btn.textContent = ok ? 'Copied ✓' : 'See console';
        setTimeout(() => (btn.textContent = was), 1400);
    }

    // ---- wiring ----------------------------------------------------------
    root.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        const d = b.dataset;
        if (d.hero !== undefined) return selectAndFly(Number(d.hero));
        if (d.grab !== undefined) return void capture(Number(d.grab));
        if (d.edit !== undefined) {
            openHero = openHero === Number(d.edit) ? -1 : Number(d.edit);
            return render();
        }
        if (d.del !== undefined) {
            const i = Number(d.del);
            if (!confirm(`Delete hero ${i + 1}${draft.heroes[i].label ? ` (${draft.heroes[i].label})` : ''}?`)) return;
            draft.heroes.splice(i, 1);
            if (sel >= draft.heroes.length) sel = draft.heroes.length - 1;
            openHero = -1;
            return save();
        }
        if (d.up !== undefined || d.down !== undefined) {
            const i = Number(d.up ?? d.down);
            const j = d.up !== undefined ? i - 1 : i + 1;
            if (j < 0 || j >= draft.heroes.length) return;
            [draft.heroes[i], draft.heroes[j]] = [draft.heroes[j], draft.heroes[i]];
            if (sel === i) sel = j; else if (sel === j) sel = i;
            if (openHero === i) openHero = j; else if (openHero === j) openHero = i;
            return save();
        }
        switch (d.act) {
            case 'fly-start': return selectAndFly(-1);
            case 'grab-start': return void capture('start');
            case 'add': return void capture(-2);
            case 'fov-clear': {
                const h = draft.heroes[sel];
                if (!h) return;
                delete h.pose.fov;
                getViewer()?.setFov(null, { animate: true });
                return save();
            }
            case 'copy': return void copyBlock(b);
            case 'revert': {
                if (!confirm('Throw away the working draft and reload this scan as it is committed in studios.js?')) return;
                try {
                    localStorage.removeItem(storeKey());
                } catch { /* nothing to clear */ }
                // Re-seed from the snapshot, not from the live record the draft
                // has been writing to.
                return seed({ id: key, ...committedByKey.get(key) });
            }
        }
    });

    q('.pb-fold').addEventListener('click', () => {
        const folded = root.classList.toggle('is-folded');
        document.documentElement.classList.toggle('pb-on', !folded);
        q('.pb-fold').textContent = folded ? '+' : '–';
    });

    fovSlider.addEventListener('input', () => {
        const deg = Number(fovSlider.value);
        fovOut.textContent = `${deg}°`;
        const v = getViewer();
        if (sel < 0) {
            draft.fov = deg;
            v?.setStudioFov(deg);
        } else {
            draft.heroes[sel].pose.fov = deg;
            v?.setFov(deg, { animate: false });
        }
        try {
            localStorage.setItem(storeKey(), JSON.stringify(draft));
        } catch { /* see save() */ }
        applyDraft?.(draft);
    });
    // Commit the slider on release: a re-render mid-drag would rebuild the thumb
    // under the pointer.
    fovSlider.addEventListener('change', render);

    /* The capture hotkey. Keyed on the viewer surface, which is where focus sits
       while the mouse is locked — the whole point is capturing a framing without
       first breaking the look to reach the panel. C is free: the walk keymap is
       WASD / arrows / QE / shift, and main.js owns the digits. */
    panel.addEventListener('keydown', (e) => {
        if (e.code !== 'KeyC' || e.metaKey || e.ctrlKey || e.altKey) return;
        if (panel.dataset.state !== 'inside') return;
        e.preventDefault();
        const i = capture(e.shiftKey ? 'start' : -2);
        flash(e.shiftKey ? 'Start captured' : `Hero ${Number(i) + 1} captured`);
    });

    function flash(text) {
        let t = document.querySelector('.pb-flash');
        if (!t) {
            t = el('div', 'pb-flash');
            document.body.appendChild(t);
        }
        t.textContent = text;
        t.classList.add('is-on');
        clearTimeout(t._timer);
        t._timer = setTimeout(() => t.classList.remove('is-on'), 1100);
    }

    /* One timer does the live work: the plan view's camera arrow, the numeric
       fields while you fly, and noticing that the window moved to another room.
       6 Hz — enough to read as live, cheap enough to ignore. */
    setInterval(() => {
        const record = getRoom();
        if (!record) return;
        if (record.id !== key) return seed(record);
        if (!draft) return;
        renderNums();
        drawMap();
    }, 160);

    const first = getRoom();
    if (first) seed(first);

    console.info('Pose bench — C captures a hero, Shift+C re-captures `start`, Esc frees the mouse.');

    return {
        /* main.js calls this when the window changes room, so the bench does not
           have to wait for its own poll to notice. */
        onRoom(record) {
            if (record && record.id !== key) seed(record);
        },
    };
}

/* Styles are injected here rather than added to public/css/site.css: site.css is
   shipped to every visitor and this tool is not. Scoped under .pb so nothing can
   reach the page, and `html.pb-on` only adds room on the right for the panel —
   no element of the viewer is re-parented or re-positioned (TEMPLATE.md gotcha
   14 is about exactly that). */
function injectStyles() {
    if (document.getElementById('pb-style')) return;
    const s = document.createElement('style');
    s.id = 'pb-style';
    s.textContent = `
    html.pb-on body{ padding-right:342px }
    @media (max-width:1100px){ html.pb-on body{ padding-right:0 } }
    .pb{ position:fixed; top:0; right:0; bottom:0; width:330px; z-index:60;
      display:flex; flex-direction:column; background:#14100c; color:#efeae2;
      border-left:1px solid rgba(239,234,226,.16);
      font:12px/1.45 Inter,ui-sans-serif,system-ui,sans-serif; }
    .pb.is-folded{ width:auto; bottom:auto; border-bottom:1px solid rgba(239,234,226,.16) }
    .pb.is-folded .pb-body{ display:none }
    .pb-head{ display:flex; align-items:center; gap:10px; padding:10px 12px;
      border-bottom:1px solid rgba(239,234,226,.12); }
    .pb-head h2{ margin:0; font-size:10px; letter-spacing:.14em; text-transform:uppercase;
      font-weight:600; color:rgba(239,234,226,.62); flex:1 }
    .pb-fold{ width:24px; height:24px; line-height:1; background:rgba(239,234,226,.08);
      border:1px solid rgba(239,234,226,.18); border-radius:5px; color:inherit; cursor:pointer }
    .pb-body{ overflow:auto; padding:12px; flex:1; overscroll-behavior:contain }
    .pb-room{ margin:0 0 12px; font-size:11px; color:rgba(239,234,226,.5);
      font-variant-numeric:tabular-nums }
    .pb-sec{ margin-bottom:16px }
    .pb-sec h3{ margin:0 0 7px; font-size:10px; letter-spacing:.12em; text-transform:uppercase;
      font-weight:600; color:rgba(239,234,226,.62) }
    .pb-dim{ letter-spacing:0; text-transform:none; font-weight:400;
      color:rgba(239,234,226,.38); font-size:10.5px }
    .pb button{ font:inherit; color:inherit; background:rgba(239,234,226,.07);
      border:1px solid rgba(239,234,226,.18); border-radius:6px; padding:6px 9px;
      cursor:pointer; text-align:left }
    .pb button:hover:not(:disabled){ border-color:#b8392e }
    .pb button:disabled{ opacity:.3; cursor:default }
    .pb-primary{ background:#b8392e; border-color:#b8392e; font-weight:600; text-align:center }
    .pb-ghost{ background:none; font-size:11px; color:rgba(239,234,226,.6); text-align:center }
    .pb-rowbtns{ display:grid; grid-template-columns:1fr 1fr; gap:6px }
    .pb-nums{ display:grid; gap:5px }
    .pb-fov-for{ margin:6px 0 0 }
    .pb-num{ display:grid; grid-template-columns:26px repeat(3,1fr); gap:4px; align-items:center }
    .pb-num label{ font-size:10px; color:rgba(239,234,226,.45) }
    .pb input[type=text],.pb input[type=number],.pb textarea,.pb select{
      font:inherit; width:100%; background:rgba(239,234,226,.06); color:inherit;
      border:1px solid rgba(239,234,226,.16); border-radius:5px; padding:4px 6px;
      font-variant-numeric:tabular-nums }
    .pb textarea{ resize:vertical; line-height:1.45 }
    .pb input:focus,.pb textarea:focus,.pb select:focus{ outline:1px solid #b8392e; border-color:#b8392e }
    .pb-fovrow{ display:grid; grid-template-columns:26px 1fr 38px; gap:6px; align-items:center;
      margin-top:8px }
    .pb-fovrow label{ font-size:10px; color:rgba(239,234,226,.45) }
    .pb-fov{ width:100%; accent-color:#b8392e }
    .pb-fovv{ text-align:right; font-variant-numeric:tabular-nums }
    .pb-heroes{ list-style:none; margin:0 0 7px; padding:0; display:grid; gap:5px }
    .pb-hero{ border:1px solid rgba(239,234,226,.13); border-radius:7px; overflow:hidden }
    .pb-hero.is-sel{ border-color:#b8392e }
    .pb-herohead{ display:flex; align-items:stretch; gap:2px; padding:3px }
    .pb-fly{ flex:1; display:flex; align-items:center; gap:7px; min-width:0;
      background:none!important; border:0!important; padding:4px 5px!important }
    .pb-n{ font-size:10px; color:rgba(239,234,226,.45); font-variant-numeric:tabular-nums }
    .pb-label{ flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
    .pb-tag{ font-size:9.5px; padding:1px 4px; border-radius:3px;
      background:rgba(239,234,226,.12); color:rgba(239,234,226,.7) }
    .pb-ico{ width:24px; padding:0!important; text-align:center!important; font-size:11px }
    .pb-del:hover{ border-color:#b8392e!important; background:#b8392e!important }
    .pb-fields{ display:grid; gap:6px; padding:7px 8px 9px;
      border-top:1px solid rgba(239,234,226,.1) }
    .pb-fields label{ display:grid; gap:3px; font-size:10px; color:rgba(239,234,226,.45) }
    .pb-mapsec .pb-map{ width:100%; height:auto; display:block; border-radius:7px;
      background:rgba(239,234,226,.04); cursor:crosshair }
    .pb-out{ display:grid; gap:6px; margin:4px 0 10px }
    .pb-hint{ margin:0; font-size:10.5px; line-height:1.55; color:rgba(239,234,226,.42) }
    .pb-hint code{ font-size:10px }
    .pb kbd{ background:rgba(239,234,226,.1); border:1px solid rgba(239,234,226,.2);
      border-radius:3px; padding:0 3px; font:inherit; font-size:10px }
    .pb-flash{ position:fixed; left:50%; bottom:26px; transform:translateX(-50%) translateY(6px);
      background:#b8392e; color:#fff; padding:7px 14px; border-radius:6px; z-index:70;
      font:600 12px Inter,sans-serif; opacity:0; pointer-events:none; transition:opacity .18s, transform .18s }
    .pb-flash.is-on{ opacity:1; transform:translateX(-50%) translateY(0) }
    `;
    document.head.appendChild(s);
}
