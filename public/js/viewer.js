// The 3D side of the viewer window. This module (and the PlayCanvas engine it imports) is only
// fetched when a visitor first clicks into a room, so the landing page pays none of its cost.
// One scan is held in memory at a time: loading a room releases the previous one.

import * as pc from 'playcanvas';
import { WalkControls, FLY_SECONDS, easeInOutCubic } from './walk-controls.js';
import { TourControls, carried } from './tour-controls.js';
import { loadBounds } from './room-bounds.js';
import { Recapture } from './recapture.js';
import { phoneFov, GlidingColour } from './phone.js';
import { checkImages } from './scan-images.js';

const SHELL = new pc.Color(0x14 / 255, 0x10 / 255, 0x0c / 255);
const DEG = Math.PI / 180;

// Full-screen phone view: a tall VERTICAL field of view so the floor and ceiling are both in
// frame while looking level. Per studio as `mobileFov`; ?fov=NN overrides it for A/B on a device.
// In landscape the horizontal span is capped instead, or a wide phone would go fisheye.
const MOBILE_FOV = 100;
const MOBILE_MAX_HFOV = 120;
// The phone layout walks 15% faster than desktop: the thumb-stick is the only way to cover ground
// there, with no Shift to hurry.
const MOBILE_SPEED_SCALE = 1.15;
const params = new URLSearchParams(location.search);
const FOV_OVERRIDE = Number(params.get('fov')) || null;
// ?lite=1 / ?full=1 force a studio's `srcMobile` / `src` on any device, for A/B on a phone
const LITE_OVERRIDE = params.has('lite') ? true : params.has('full') ? false : null;
// A phone loads a room's 700K scan, where it has one. ?model=1m gives it the 1M one instead, and
// ?model=ultralight gives the 700K one to anything else that loads the lighter scan.
const MODEL = params.get('model');
// SuperSplat re-bakes view-dependent colour every 0.2° of camera change, which a desktop shrugs
// off. On a phone it is too much to do whole, so there it is done a slice a frame (phone.js).
const COLOR_UPDATE_DESKTOP = 0.2;
const HAND_OVER = 0.8;          // seconds a phone's view takes to widen or narrow between the tour and free roam
// On a desktop the re-bake is still the dearest part of a moving frame, so while the camera travels it may fall
// up to 1° behind: a quarter of one level in 255 on average against colour baked fresh, for half the work. It is
// back to 0.2° as the camera slows, so nothing is ever left behind once it stops (see _keepColour).
const COLOR_UPDATE_MOVING = 1;
const COLOR_EVERY = 4;          // frames a near splat may wait for its colour at a steady speed
// Free roam draws only while there is something new to draw, and for this many frames after: long enough for a
// sort that runs on the CPU, and for the scan to notice the camera has moved (it looks every tenth frame).
const AWAKE_FRAMES = 30;
const AUTHOR = params.has('author');
// Pixels drawn while a room is shown through authored looks, which draw it several times a frame. The
// budget Hero Studio authors at; an ordinary screen's window is under it anyway.
const RECAPTURE_PIXELS = 2.0e6;
// how long the picture of a room outlives it: the gate's own fade (.gate in css/site.css), and a little over
const STILL_MS = 750;

export class Viewer {
    static async create(canvas, surface, options) {
        const device = await pc.createGraphicsDevice(canvas, {
            // ?gl forces WebGL2 on a WebGPU machine, to check the CPU-sort path (and its lens) on desktop
            deviceTypes: params.has('gl') ? [pc.DEVICETYPE_WEBGL2] : [pc.DEVICETYPE_WEBGPU, pc.DEVICETYPE_WEBGL2],
            antialias: false,
            depth: true,
            stencil: false,
            powerPreference: 'high-performance'
        });
        const viewer = new Viewer(canvas, surface, device, options);
        // some browsers unpack a scan's images wrongly; from then on ours are read by our own reader
        viewer.ownImages = await checkImages(viewer.app);
        return viewer;
    }

    asset = null;
    entity = null;
    _active = false;
    _visible = true;
    _cancelReady = null;
    _immersive = false;
    _opening = false;       // a scan is streaming in behind the gate
    _budget = false;        // the room is drawn at RECAPTURE_PIXELS, for its looks
    _awake = AWAKE_FRAMES;  // frames still to draw before free roam holds its picture
    _view = '';             // where the camera was when it last drew
    _was = null;            // its place a frame ago, for how fast it is travelling
    _studio = null;
    // The live field of view, when it differs from the studio's own `fov`: a hero
    // whose `pose.fov` tightens or widens the framing sets this, and Reset view
    // (or a hero without one) hands it back. Null means "the studio's fov".
    _fov = null;
    _fovTween = null;
    _hand = null;           // a phone's view on its way between the tour's and free roam's
    _shiftTween = null;     // the picture on its way across the window (see setShift)

    constructor(canvas, surface, device, { stick } = {}) {
        this.surface = surface;
        this.canvas = canvas;
        this.deviceType = device.deviceType;

        const app = new pc.Application(canvas, { graphicsDevice: device });
        this.app = app;
        // cross-origin scans (e.g. streamed .sog textures) need anonymous CORS on image loads
        app.loader.getHandler('texture').imgParser.crossOrigin = 'anonymous';
        app.setCanvasFillMode(pc.FILLMODE_NONE);
        app.setCanvasResolution(pc.RESOLUTION_AUTO);

        // scene-level splat settings, matched to the SuperSplat viewer
        const webgpu = device.deviceType === 'webgpu';
        // Every part of a scan is otherwise read back from the graphics card as it arrives, for a sort on the
        // CPU that WebGPU never does. __tourRadii, an authoring helper, reads the same copy.
        app.scene.gsplatCentersEnabled = !webgpu || AUTHOR;
        const gsplat = app.scene.gsplat;
        gsplat.lodUpdateAngle = 90;
        gsplat.lodBehindPenalty = 5;
        gsplat.lodMode = pc.GSPLAT_LODMODE_DISTANCE;
        gsplat.minContribution = 1;
        gsplat.alphaClip = 1 / 255;
        gsplat.radialSorting = true;
        gsplat.colorUpdateAngle = COLOR_UPDATE_DESKTOP;
        gsplat.renderer = webgpu ? pc.GSPLAT_RENDERER_RASTER_GPU_SORT : pc.GSPLAT_RENDERER_RASTER_CPU_SORT;
        // WebGL2 sorts on the CPU, so it gets a smaller splat budget
        gsplat.splatBudget = (pc.platform.mobile ? 2 : 4) * (webgpu ? 1 : 0.5) * 1e6;

        const camera = new pc.Entity('camera', app);
        camera.addComponent('camera', {
            clearColor: SHELL,
            fov: 90,
            nearClip: 0.03,
            farClip: 600,
            toneMapping: pc.TONEMAP_LINEAR
        });
        app.root.addChild(camera);
        this.camera = camera;

        // Two camera rigs, one live at a time. 'tour' is the Elegance tour's orbit camera, locked
        // onto a point and arcing round it; 'walk' is the first-person free roam. Both speak the
        // small vocabulary the update below reads -- position / yaw / pitch, update(dt), setPose /
        // flyTo / jumpTo / reset -- so nothing here branches on which is live. Both stay attached
        // to the surface; the one that is not live is disabled, and ignores input.
        this.rigs = {
            walk: new WalkControls(surface, { stick }),
            tour: new TourControls(surface)
        };
        for (const rig of Object.values(this.rigs)) rig.free = AUTHOR;
        this.rig = 'walk';
        this.controls = this.rigs.walk;
        this._exposeHelpers();
        app.on('update', (dt) => {
            const c = this.controls;
            c.update(dt);
            if (this._fovTween) this._advanceFov(dt);
            if (this._hand) this._advanceHand(dt);
            if (this._shiftTween) this._advanceShift(dt);
            camera.setPosition(c.position[0], c.position[1], c.position[2]);
            camera.setEulerAngles(c.pitch, c.yaw, 0);
            this._keepColour(c.position);
            // after the camera has moved, so the lens measures depth from where the frame is drawn
            if (this._opening) this.recapture.rescan();
            // a picture with old colour in it is not finished, in free roam or under a look
            if (this.colour.tick()) { this.recapture.touch(); this._wake(); }
            this.recapture.update(dt, this._active && this._visible, this.controls.flying, this.controls.resting);
            // back to full resolution once the last look has eased away; here and not later, because a
            // canvas resized after its frame is drawn shows a black one
            if (this._budget && !this._opening && this.rig === 'walk' && !this.recapture.on) this.useLooks(false);
            this._keepDrawing();
        });
        // more of the scan has arrived, or is still on its way
        const system = app.systems.gsplat;
        system.on('frame:request', () => { this._wake(); if (this._drawsPlain) app.renderNextFrame = true; });
        system.on('frame:ready', (cam, layer, ready, loading) => { if (!ready || loading) this._wake(); });
        // the browser may have thrown the picture away while nobody was looking, or lost the graphics card
        this._wake = this._wake.bind(this);
        document.addEventListener('visibilitychange', this._wake);
        device.on('devicerestored', this._wake);
        // The tour's looks: the lens, light and grade a point is shown through (synthetic recapture).
        // Nothing is built, and nothing costs anything, until a room that has them is opened.
        this.recapture = new Recapture(app, camera, canvas);
        // the lens slid sideways, as an architect's camera does it: the picture moves and the view does not turn
        camera.camera.calculateProjection = (m) => { m.data[8] = -this.recapture.shift; };
        if (params.has('blur')) this.recapture.shutter = Math.min(1, Math.max(0, +params.get('blur') || 0));
        this.recapture.onEngage = () => this._updateRendering();
        this.colour = new GlidingColour(app);
        this.model = MODEL;

        this._resize = new ResizeObserver(() => this._fit());
        this._resize.observe(surface);
        this._intersect = new IntersectionObserver(([entry]) => {
            this._visible = entry.isIntersecting;
            this._updateRendering();
        });
        this._intersect.observe(surface);

        this._fit();
        app.start();
        this._updateRendering();
    }

    // true while loading or inside; false stops drawing while the gate covers the canvas
    setActive(on) {
        this._active = on;
        if (!on) this.controls.setEnabled(false);
        this._updateRendering();
    }

    enableControls(on) {
        this.controls.setEnabled(on);
    }

    // Hand the camera to the other rig, from exactly where it stands: the visitor sees no cut,
    // only the controls change. The page moves it on from there (the tour flies to a point;
    // free roam stays put). Returns false if that rig is already live.
    setRig(name) {
        const next = this.rigs[name];
        const prev = this.controls;
        if (!next || next === prev) return false;
        const pose = prev.getPose(this.camera.camera.fov);
        const enabled = prev.enabled;
        prev.setEnabled(false);
        prev.releaseLock();
        this.controls = next;
        this.rig = name;
        // a phone sees free roam and each point through fields of view of their own: go over gently
        if (this._immersive) this._hand = { from: this.camera.camera.fov, t: 0 };
        next.jumpTo(pose);
        next.setEnabled(!!enabled);
        this._fit();
        return true;
    }

    // The room about to load has authored looks (or no longer does): build what they need while the gate
    // is still down, and keep the picture inside the pixel budget they are drawn at.
    useLooks(on) {
        if (on) this.recapture.prepare();
        // a phone starts from one lens sample and is given more as it shows it can carry them
        if (on && this._immersive && !this._budget) this.recapture.live = 1;
        if (this._budget === !!on) return;
        this._budget = !!on;
        this._fit();
    }

    // Set off for a point's look as the camera does (`over`: the seconds the flight takes), open it onto its
    // subject on arrival, or ease back to the plain scan (null). See recapture.js.
    setShot(shot, opts) {
        if (opts?.over) this.recapture.travel(shot, opts);
        else if (shot) this.recapture.open(shot, opts);
        else this.recapture.close(opts);
        this.app.renderNextFrame = true;
    }

    // full-screen phone mode: switches the camera to the tall vertical field of view
    setImmersive(on) {
        this._immersive = on;
        this.rigs.walk.setLockable(!on);
        this.rigs.walk.speedScale = on ? MOBILE_SPEED_SCALE : 1;
        this.colour.setOn(on);
        this.recapture.phone = on;
        if (!on) this.app.scene.gsplat.colorUpdateAngle = COLOR_UPDATE_DESKTOP;
        this._fit();
    }

    // How far view-dependent colour may fall behind the camera this frame: further the faster it travels, and
    // hardly at all as it comes to rest, so a flight easing in to a point arrives with its colours up to date.
    _keepColour(at) {
        const was = this._was, step = was ? Math.hypot(at[0] - was[0], at[1] - was[1], at[2] - was[2]) : 0;
        this._was = [at[0], at[1], at[2]];
        if (this._immersive) return;
        const gsplat = this.app.scene.gsplat, stopped = !step && gsplat.colorUpdateAngle > COLOR_UPDATE_DESKTOP;
        gsplat.colorUpdateAngle = Math.min(COLOR_UPDATE_MOVING, Math.max(COLOR_UPDATE_DESKTOP, Math.atan(step * COLOR_EVERY) / DEG));
        // Stopped dead, by a wall or a jump: the engine only looks at colour in a frame that travels, so it is
        // given one, of a few thousandths of a millimetre.
        if (stopped) this.camera.setPosition(at[0] + 2e-5, at[1], at[2]);
    }

    // Where `spot` falls across the window from a pose, as a fraction of its half-width from the centre.
    across({ position, target }, spot, fov) {
        const f = target.map((v, i) => v - position[i]), v = spot.map((s, i) => s - position[i]);
        const ahead = (v[0] * f[0] + v[1] * f[1] + v[2] * f[2]) / Math.hypot(...f), right = (v[2] * f[0] - v[0] * f[2]) / Math.hypot(f[0], f[2]);
        const { clientWidth: w, clientHeight: h } = this.surface, half = Math.tan((fov * DEG) / 2);
        return right / Math.max(ahead, 1e-3) / (w >= h ? half : (half * w) / h);
    }

    // Move the picture across the window, by a fraction of its half-width. The camera itself stays as it is, so a
    // point's arc and the room's edges are what they were. Eased over `seconds`, or at once without.
    setShift(to, seconds = 0) {
        const was = this._shiftTween, from = this.recapture.shift, speed = was?.now ?? 0;
        if ((was?.to ?? from) === to && seconds) return;
        this._shiftTween = seconds ? { from, to, t: 0, seconds, speed, now: speed } : null;
        if (!seconds) this.recapture.shift = to;
        this.app.renderNextFrame = true;
    }

    // on the flight's own curve and clock, like the field of view below
    _advanceShift(dt) {
        const f = this._shiftTween, was = this.recapture.shift;
        dt = Math.min(dt, 0.1);
        f.t = Math.min(1, f.t + dt / f.seconds);
        const k = easeInOutCubic(f.t);
        this.recapture.shift = f.t === 1 ? f.to : f.from + (f.to - f.from) * k + carried(f.speed, f.t * f.seconds, k);
        f.now = dt > 0 ? (this.recapture.shift - was) / dt : f.now;
        if (f.t === 1) this._shiftTween = null;
        this.app.renderNextFrame = true;
    }

    resetView() {
        this.controls.reset();
        // Reset view means the studio's opening framing, fov included.
        this.setFov(null, { animate: false });
    }

    // Eased on the flight's own curve and duration (see flyTo). Writes the camera
    // directly rather than calling _fit(): re-sizing the backing store once a frame
    // to change one number is not free, and nothing else about the fit has moved.
    _advanceFov(dt) {
        const f = this._fovTween;
        // the same longest step the camera takes, or a slow frame would leave the two out of step
        dt = Math.min(dt, 0.1);
        f.t = Math.min(1, f.t + dt / f.seconds);
        const was = f.live, k = easeInOutCubic(f.t);
        f.live = f.from + (f.to - f.from) * k + carried(f.speed, f.t * f.seconds, k);
        f.now = dt > 0 ? (f.live - was) / dt : f.now;
        if (!this._immersive) {
            const cam = this.camera.camera;
            cam.fov = f.live;
            for (const rig of Object.values(this.rigs)) rig.mouseDegPerPx = 0.15 * cam.fov / 120;
        } else if (this.rig === 'tour') this.camera.camera.fov = this._phoneView();
        if (f.t >= 1) {
            this._fovTween = null;
            this._fit();
        }
        this.app.renderNextFrame = true;
    }

    // The full-screen phone view, in degrees up the screen: a point's own framing on the tour, the room's tall
    // one in free roam, and never so wide across that a phone on its side goes fisheye.
    _phoneView() {
        const { clientWidth: w, clientHeight: h } = this.surface, room = FOV_OVERRIDE ?? this._studio?.mobileFov ?? MOBILE_FOV;
        const want = this.rig === 'tour' ? phoneFov(this._fovTween?.live ?? this.fov, w, h, room) : room;
        const fov = Math.min(want, 2 * Math.atan(Math.tan((MOBILE_MAX_HFOV * DEG) / 2) * (h / w)) / DEG);
        return this._hand ? this._hand.from + (fov - this._hand.from) * easeInOutCubic(this._hand.t) : fov;
    }

    _advanceHand(dt) {
        this._hand.t = Math.min(1, this._hand.t + Math.min(dt, 0.1) / HAND_OVER);
        if (this._hand.t === 1) this._hand = null;
        this.camera.camera.fov = this._phoneView();
        if (!this._hand) this._fit();
        this.app.renderNextFrame = true;
    }

    // called each frame the visitor walks, so the page can put away a hero card they've left
    set onUserMove(fn) {
        this.rigs.walk.onUserMove = fn;
    }

    // phones (the full-screen touch layout) and WebGL2, whose sort runs on the CPU, get a studio's
    // lighter `srcMobile` where it has one; a WebGPU desktop gets the full `src`
    get lite() {
        return LITE_OVERRIDE ?? (this._immersive || pc.platform.mobile || this.deviceType !== 'webgpu');
    }

    // Glide to a hero pose, { position, target, fov? }. A framing is as much the
    // field of view as the position, so `pose.fov` travels with the flight and a
    // hero without one eases back to the studio's. Runs to completion even if the
    // visitor steers away mid-flight: a fov abandoned halfway is a framing nobody
    // authored, where the destination's at least is.
    flyTo(pose, seconds) {
        this.controls.flyTo(pose, seconds);
        this.setFov(pose.fov ?? null, { animate: true, seconds });
        this.app.renderNextFrame = true;
    }

    // Jump straight onto a pose, no flight — the pose bench's numeric nudges.
    jumpTo(pose) {
        this.controls.jumpTo(pose);
        this.setFov(pose.fov ?? null, { animate: false });
        this.app.renderNextFrame = true;
    }

    // Re-aim Reset view at a newly authored `start` without moving the visitor.
    setHome(start) {
        for (const rig of Object.values(this.rigs)) rig.setHome(start);
    }

    // The current framing as a paste-ready { position, target, fov }.
    getPose() {
        return this.controls.getPose(this.camera.camera.fov);
    }

    // The studio's own fov — what the view falls back to with no hero override.
    get studioFov() {
        return this._studio?.fov ?? 90;
    }

    get fov() {
        return this._fov ?? this.studioFov;
    }

    // The studio's own `fov`, edited live. The pose bench writes through to the
    // scan record it is authoring, so the Copy block and the view agree.
    setStudioFov(deg) {
        if (this._studio) this._studio.fov = deg;
        this._fov = null;
        this._fovTween = null;
        this._fit();
    }

    // deg = null restores the studio's fov. The phone's full-screen view keeps its
    // own tall vertical fov (`mobileFov`): a framing authored in the window's
    // "wider side" convention does not translate to it, exactly as `fov` itself
    // has never applied there.
    setFov(deg, { animate = false, seconds = FLY_SECONDS } = {}) {
        const to = deg ?? null;
        if (!animate) {
            this._fovTween = null;
            this._hand = null;
            this._fov = to;
            this._fit();
            this.app.renderNextFrame = true;
            return;
        }
        // cut short on its way somewhere else, it sets off from where it had got to, at the speed it had
        const from = this._fovTween?.live ?? this.fov, speed = this._fovTween?.now ?? 0;
        const target = to ?? this.studioFov;
        this._fov = to;
        this._fovTween = Math.abs(target - from) < 0.01 && Math.abs(speed) < 0.01
            ? null
            : { from, to: target, t: 0, seconds, live: from, speed, now: speed };
        if (!this._fovTween) this._fit();
    }

    load(studio, onProgress) {
        this.unload();

        const least = this.model ? this.model === 'ultralight' : this._immersive;
        const small = (least && studio.srcUltralight) || studio.srcMobile;
        const url = (this.lite && small) || studio.src;
        const filename = url.split('?')[0].split('/').pop();
        const asset = new pc.Asset(`${studio.id}/${filename}`, 'gsplat', { url, filename });
        this.asset = asset;

        this._studio = studio;
        this._fov = null;
        this._fovTween = null;
        this._fit();
        // both rigs learn the room, so either can take over mid-visit
        for (const rig of Object.values(this.rigs)) rig.setPose(studio.start, studio.bounds ?? null, studio.walk ?? null);

        const cancelled = () => this.asset !== asset;
        // the room's measured edges: a small file, in hand long before the scan is
        const fenced = loadBounds(studio).then((room) => {
            if (!cancelled()) for (const rig of Object.values(this.rigs)) rig.setRoom(room);
        });
        this._opening = true;

        return new Promise((resolve, reject) => {
            asset.on('progress', (received, length) => {
                if (!cancelled() && length > 0) onProgress?.(Math.min(1, received / length), 'download');
            });

            asset.once('load', () => {
                if (cancelled()) return;
                const entity = new pc.Entity('scan', this.app);
                entity.setLocalEulerAngles(...(studio.rotation ?? [0, 0, 180]));
                entity.addComponent('gsplat', { unified: true, asset });
                entity.gsplat.lodRangeMin = 0;
                entity.gsplat.lodRangeMax = 1000;
                this.app.root.addChild(entity);
                this.entity = entity;
                onProgress?.(1, 'stream');

                // resolve once the first view is fully streamed and sorted (or after a grace period)
                const system = this.app.systems.gsplat;
                const finish = () => {
                    this._cancelReady?.();
                    this._opening = false;
                    if (cancelled()) return;
                    this._still?.remove();      // a quick load can beat the fade, and this is the last room's
                    fenced.then(resolve);
                };
                const onReady = (cam, layer, ready, loading) => {
                    if (ready && loading === 0) finish();
                };
                const timer = setTimeout(finish, 20000);
                system.on('frame:ready', onReady);
                this._cancelReady = () => {
                    system.off('frame:ready', onReady);
                    clearTimeout(timer);
                    this._cancelReady = null;
                };
            });

            asset.once('error', (err) => {
                if (cancelled()) return;
                this.unload();
                reject(new Error(typeof err === 'string' ? err : err?.message ?? 'Failed to load scan'));
            });

            this.app.assets.add(asset);
            this.app.assets.load(asset);
        });
    }

    unload() {
        this._leaveStill();
        this._cancelReady?.();
        this.recapture.close({ snap: true });
        this.colour.drop();
        this._hand = null;
        this._opening = false;
        for (const rig of Object.values(this.rigs)) {
            rig.setEnabled(false);
            rig.releaseLock();
        }
        if (this.entity) {
            this.entity.destroy();
            this.entity = null;
        }
        if (this.asset) {
            const asset = this.asset;
            this.asset = null;
            this.app.assets.remove(asset);
            asset.unload();
        }
    }

    // The cover takes a moment to come down over a room that is gone at once. The last picture of it stays
    // underneath for that long, so leaving is a fade and not a cut to black.
    _leaveStill() {
        if (!this.entity || this._opening || !this._active || !this._visible) return;
        const { photo, engaged } = this.recapture, shown = engaged && photo && !photo.hidden ? photo : this.canvas;
        // a WebGPU canvas only holds its picture in the task that drew it
        if (shown === this.canvas) this.app.render();
        else this.recapture.darkroom.again?.();
        if (!shown.width || !shown.height) return;
        const still = document.createElement('canvas');
        still.className = 'viewer-still';
        still.setAttribute('aria-hidden', 'true');
        still.width = shown.width;
        still.height = shown.height;
        still.getContext('2d').drawImage(shown, 0, 0);
        (photo ?? this.canvas).after(still);
        this._still = still;
        setTimeout(() => still.remove(), STILL_MS);
    }

    destroy() {
        this.unload();
        this._resize.disconnect();
        this._intersect.disconnect();
        document.removeEventListener('visibilitychange', this._wake);
        for (const rig of Object.values(this.rigs)) rig.destroy();
        this.recapture.destroy();
        this.app.destroy();
    }

    _fit() {
        const w = this.surface.clientWidth;
        const h = this.surface.clientHeight;
        if (!w || !h) return;
        const dense = Math.min(window.devicePixelRatio || 1, 2);
        this.app.graphicsDevice.maxPixelRatio = this._budget ? Math.min(dense, Math.sqrt(RECAPTURE_PIXELS / (w * h))) : dense;
        this.app.resizeCanvas(w, h);
        const cam = this.camera.camera;
        let vfov;
        if (this._immersive) {
            vfov = this._phoneView();
            cam.horizontalFov = false;
            cam.fov = vfov;
        } else {
            // SuperSplat's convention: fov spans the wider side of the window
            const fov = this._fovTween ? this._fovTween.live : this.fov;
            cam.horizontalFov = w >= h;
            cam.fov = fov;
            vfov = w >= h ? 2 * Math.atan(Math.tan((fov * DEG) / 2) * (h / w)) / DEG : fov;
        }
        // a touch drag moves the scene with the finger: the window height spans the vertical fov
        // locked mouse look at SuperSplat's rate: orbitSpeed 18 x 0.5 sensitivity / 60, scaled by fov / 120
        for (const rig of Object.values(this.rigs)) {
            rig.touchDegPerPx = vfov / h;
            rig.mouseDegPerPx = 0.15 * cam.fov / 120;
        }
        this.app.renderNextFrame = true;
    }

    // Console helpers for authoring, in the Bluedio viewer's idiom:
    //   __logPose()   paste-ready { position, target, fov } for a studio's `start` or a hero pose
    //   __walk(0|1)   drop / restore the eye-height lock and region (?author starts with it off)
    //   __walkDebug() distance to the region edge in metres, and the backstop count
    _exposeHelpers() {
        const c = this.rigs.walk;
        const fmt = (v) => `[${v.join(', ')}]`;
        window.__logPose = () => {
            const p = this.controls.getPose(this.camera.camera.fov);
            console.log(`{ position: ${fmt(p.position)}, target: ${fmt(p.target)}, fov: ${p.fov} }`);
            return p;
        };
        window.__walk = (on) => {
            c.free = !on;
            if (on) c.reset();
            return c.walking;
        };
        window.__walkDebug = () => {
            if (!c.region) return c.walk ? 'height-locked, no region' : 'no walk block for this studio';
            const d = c.region.distanceAt(c.position[0], c.position[2]);
            return { distance: Math.round(d * 1000) / 1000, inside: d >= 0, backstops: c.region.backstops };
        };
        if (AUTHOR) console.info('Studio viewer: authoring mode, walk lock off (Q / E for height). __logPose() prints the current pose.');
    }

    _updateRendering() {
        const on = this._active && this._visible;
        // While a look is open it draws the frames itself, several to each one shown. Without one, _keepDrawing
        // asks for a frame whenever there is something new to see, and the graphics card rests when there is not.
        this.app.autoRender = false;
        this._wake();
        if (on) this.app.renderNextFrame = true;
    }

    _wake() {
        this._awake = AWAKE_FRAMES;
    }

    // the engine draws the room itself, plainly: nobody's look is on it
    get _drawsPlain() {
        return this._active && this._visible && !this.recapture?.engaged;
    }

    _keepDrawing() {
        if (!this._drawsPlain) return;
        const p = this.camera.getPosition(), c = this.controls, view = `${p.x}|${p.y}|${p.z}|${c.pitch}|${c.yaw}|${this.camera.camera.fov}|${this.recapture.shift}`;
        if (view !== this._view || this._opening) { this._view = view; this._wake(); }
        if (this._awake > 0) { this._awake--; this.app.renderNextFrame = true; }
    }
}
