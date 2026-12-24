// What the full-screen phone layout does differently in 3D: how an authored point is framed on a screen of
// another shape, and how view-dependent colour keeps up with the camera on a small graphics chip.

import * as pc from 'playcanvas';

const DEG = Math.PI / 180;

// ---- framing ----------------------------------------------------------------------------------------------
// A point is authored in a 4:3 window whose right third lies under the rail, with its subject on the camera's
// axis. A phone keeps the place and the direction exactly; only the field of view answers to the screen. Upright
// it shows this much of the authored half-width, which leaves the subject as large as the tall screen allows;
// on its side it shows the authored height. Returns degrees, up the screen.
const UPRIGHT = 0.6;
const AUTHORED_ASPECT = 4 / 3;

export function phoneFov(wideDeg, w, h, most) {
    const t = Math.tan((wideDeg * DEG) / 2);
    return Math.min(most, 2 * Math.atan(Math.max((UPRIGHT * t * h) / w, t / AUTHORED_ASPECT)) / DEG);
}

// ---- colour -----------------------------------------------------------------------------------------------
// A splat's colour depends on where it is seen from, and the engine works it out into a texture whenever the
// camera has moved far enough. It keeps count for each block of a scan. A phone's scan is one file, so it is one
// block: with the camera inside it, nothing changed for tan(30°) = 0.58 of travel and then the whole room changed
// colour in a single frame. That was the snap.
//
// Here a moving camera refreshes a few rows of that texture in every frame, a different few each time, all of them
// in SLICES frames. No splat is ever more than that many frames behind, no two frames differ by a jump, and each
// costs a SLICES-th of what a full refresh does. A camera that stops is followed by the slices still owed.
//
// This is the one place the phone layout reaches past the engine's public API. It is feature-checked: if the
// engine's shape has moved it warns once and the engine's own refresh is left to do it, at FALLBACK_ANGLE.
// Re-check on every PlayCanvas bump: grep for `renderColor`, `_partialData` and `appendSubDraws`.
export const SLICES = 4;
const FALLBACK_ANGLE = 3;

export class GlidingColour {
    slices = SLICES;
    on = false;
    owed = 0;                       // slices still to refresh before every splat is up to date
    _spent = true;                  // this frame's slice is drawn; a look draws the scan several times a frame
    _next = 0;
    _worlds = new Set();
    _table = null;
    _last = null;

    constructor(app) {
        this.app = app;
    }

    setOn(on) {
        this.on = on;
        if (on) this.fit();
    }

    // Once a frame, before it is drawn. True while there is colour to catch up on, so the frame must be drawn.
    tick() {
        if (!this.on) return false;
        this._spent = false;
        this.fit();
        return this.owed > 0;
    }

    fit() {
        const gsplat = this.app.scene.gsplat;
        for (const cam of this.app.renderer?.gsplatDirector?.camerasMap?.values?.() ?? []) {
            for (const layer of cam?.layersMap?.values?.() ?? []) {
                const world = layer?.gsplatManager?.world;
                if (world && !this._worlds.has(world)) this._take(world);
            }
        }
        const angle = this._failed ? FALLBACK_ANGLE : 0;
        if (gsplat.colorUpdateAngle !== angle) gsplat.colorUpdateAngle = angle;
    }

    _take(world) {
        this._worlds.add(world);
        if (typeof world.bake !== 'function' || !this._shaped(world.workBuffer)) return this._fail();
        const bake = world.bake, self = this;
        world.bake = function (version, camera, ...rest) {
            self._hold(world.workBuffer);
            const result = bake.call(this, version, camera, ...rest);
            // the camera has stopped, and the engine with it
            if (self.on && self.owed > 0 && !self._spent) {
                const { buffer, splat, colours } = self._last;
                if (world.workBuffer === buffer && world.currentState?.splats.includes(splat)) self._draw(buffer, splat, camera, colours);
                else self.owed = 0;
            }
            return result;
        };
    }

    _shaped(buffer) {
        const pass = buffer?.colorRenderPass;
        return typeof buffer?.renderColor === 'function' && typeof pass?.update === 'function' && typeof pass?.render === 'function'
            && Array.isArray(pass?._partialData) && !!pass?._subDrawTexture;
    }

    _fail() {
        if (this._failed) return;
        this._failed = true;
        console.warn(`Studio viewer: this engine refreshes colour another way. Falling back to every ${FALLBACK_ANGLE} degrees.`);
    }

    // the engine makes a new buffer when a scan needs another format
    _hold(buffer) {
        if (buffer.__gliding) return;
        if (!this._shaped(buffer)) return this._fail();
        buffer.__gliding = true;
        const whole = buffer.renderColor;
        buffer.renderColor = (splats, camera, colours, changed) => {
            const [splat] = splats;
            // a scan streamed in blocks keeps the engine's own count
            const one = this.on && !this._failed && splats.length === 1 && !splat.octreeNodes && !splat.intervals.length && splat.intervalOffsets?.length === 1;
            if (!one) return whole.call(buffer, splats, camera, colours, changed);
            this.owed = this.slices;
            this._last = { buffer, splat, colours };
            if (!this._spent) this._draw(buffer, splat, camera, colours);
        };
    }

    _draw(buffer, splat, camera, colours) {
        const pass = buffer.colorRenderPass, table = this._rows(buffer, splat);
        if (!pass.update([splat], camera, colours, null)) return;
        const own = pass._subDrawTexture, [base, count] = table.slices[this._next];
        pass._partialData[0] = base;
        pass._partialData[1] = count;
        pass._subDrawTexture = table.texture;
        pass.render();
        pass._subDrawTexture = own;
        this._next = (this._next + 1) % this.slices;
        this._spent = true;
        this.owed--;
    }

    // The rows of the texture this scan lies in, dealt out one to each slice in turn. A row is about a thousand
    // neighbouring splats, so every slice touches the whole room.
    _rows(buffer, splat) {
        const width = buffer.textureSize, n = this.slices, from = splat.intervalOffsets[0], t = this._table;
        if (t && t.splat === splat && t.width === width && t.n === n && t.from === from) return t;
        t?.texture.destroy();
        const deal = Array.from({ length: n }, () => []);
        for (let done = 0; done < splat.activeSplats;) {
            const at = from + done, row = Math.floor(at / width), col = at % width, count = Math.min(width - col, splat.activeSplats - done);
            deal[row % n].push([(row | (1 << 16)) >>> 0, col, col + count, done]);
            done += count;
        }
        const slices = [];
        let base = 0;
        for (const rows of deal) { slices.push([base, rows.length]); base += rows.length; }
        const texture = new pc.Texture(this.app.graphicsDevice, {
            name: 'glidingColour', width: Math.max(base, 1), height: 1, format: pc.PIXELFORMAT_RGBA32U, mipmaps: false,
            minFilter: pc.FILTER_NEAREST, magFilter: pc.FILTER_NEAREST, addressU: pc.ADDRESS_CLAMP_TO_EDGE, addressV: pc.ADDRESS_CLAMP_TO_EDGE,
            levels: [new Uint32Array(deal.flat(2))]
        });
        this._next = 0;
        return (this._table = { splat, width, n, from, slices, texture });
    }

    // the scan is going: nothing of it is owed any more, and nothing of it is kept
    drop() {
        this.owed = 0;
        this._last = null;
        this._table?.texture.destroy();
        this._table = null;
    }
}
