// Camera for the tour view: an ORBIT camera, where the walking viewer has a first-person one.
//
// A tour point is not a place you stand, it is a thing you are shown, so the camera is stored as
// (pivot, radius, yaw, pitch) and the position is derived from them every frame. Three things
// fall out of that choice and none of them is free any other way:
//
//   - a drag turns the OBJECT rather than your head: the camera swings around the pivot and keeps
//     looking at it, which is what "locked onto a point" has to mean;
//   - a move between points interpolates the five numbers, so the camera ARCS across the room
//     instead of dollying through it in a straight line;
//   - the idle motion is one number moving (yaw), and it reads as the piece turning slowly.
//
// The arc model and the pendulum sway are ported from the Bluedio viewer's src/core/orbit.ts,
// including the two lessons already paid for there: an arc may be ASYMMETRIC (a piece backed
// against a wall needs an arc that excludes the wall), and its edges are ELASTIC, because a hard
// clamp on a one-sided arc reads as dead input rather than as a limit.
//
// It stands in for WalkControls, so it speaks the same small vocabulary the Viewer reads:
// position / yaw / pitch, update(dt), and the setPose / flyTo / reset / getPose calls.

const DEG = Math.PI / 180;

// Hero-to-hero flight. Longer than the window's 1.6 s: the tour's moves cross the room with the
// pivot in flight too, and that extra beat is most of what makes them read as expensive rather
// than quick. The viewer's fov tween is handed the same number, so framing and move land together.
export const FLY_SECONDS = 2.1;

const DEFAULT_ORBIT = { mode: 'sway', arc: [-14, 14], speed: 3.5, ease: 5, radius: 1 };

// Squishy travel past each end of the yaw arc, degrees. See orbit.ts: the compression is
// exponential and asymptotic, so no drag exceeds the arc by more than this, and it is stateless --
// the stored yaw IS the compressed value, so releasing and re-dragging needs no spring bookkeeping.
const SOFT_OVERSHOOT = 7;

const PITCH_BAND = 15;          // degrees either side of the landing pitch
const PITCH_FLOOR = -55;
const PITCH_CEIL = 78;
const ZOOM_IN = 0.62;           // closest, as a fraction of the landing radius
const ZOOM_OUT = 1.3;           // furthest
const IDLE_BEFORE_SWAY = 1.1;   // seconds of no input before the sway starts again
const DRAG_DEG_PER_PX = 0.13;
const WHEEL_GAIN = 0.0009;      // wheel delta -> fraction of the radius
const ZOOM_BLEND = 7;           // how fast the radius eases onto where the wheel sent it

export const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const shortestAngle = (from, to) => ((((to - from) % 360) + 540) % 360) - 180;
const lerp = (a, b, k) => a + (b - a) * k;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// An elastic clamp: inside [lo, hi] it is the identity; outside it compresses asymptotically
// toward `give` degrees past the edge.
function soften(v, lo, hi, give) {
    if (v > hi) return hi + give * (1 - Math.exp((hi - v) / give));
    if (v < lo) return lo - give * (1 - Math.exp((v - lo) / give));
    return v;
}

// { position, target } -> the orbit state that frames it.
//
// The thing a point is about is NOT on the camera's axis. These poses are authored with the rail's
// third already left clear on the right, so the subject sits off to the LEFT of centre -- and a
// camera that orbits its own axis makes the room slide past a subject that is beside it, which is
// the one thing an arc must not do. So the pivot is taken along a ray through where the subject
// actually is: `aim` across the frame, `radius` deep. The angle between that ray and the camera's
// own is carried with the state as the aim offset, and the camera keeps it at every point of the
// arc. That is what makes this safe: it changes what the view turns AROUND, never what it looks
// at, so the framing on arrival is the authored one whatever the aim says.
function stateFromPose(pose, orbit = {}, fovDeg = 90, defaultAim = 0) {
    const [px, py, pz] = pose.position;
    const dx = pose.target[0] - px, dy = pose.target[1] - py, dz = pose.target[2] - pz;
    const camYaw = Math.atan2(-dx, -dz) / DEG;
    const camPitch = Math.atan2(dy, Math.hypot(dx, dz)) / DEG;

    // A measured pivot wins outright, and the offsets fall out of where it is.
    if (orbit.pivot) {
        const vx = orbit.pivot[0] - px, vy = orbit.pivot[1] - py, vz = orbit.pivot[2] - pz;
        const yaw = Math.atan2(-vx, -vz) / DEG;
        const pitch = Math.atan2(vy, Math.hypot(vx, vz)) / DEG;
        return {
            pivot: [...orbit.pivot],
            radius: Math.max(Math.hypot(vx, vy, vz), 0.05),
            yaw,
            pitch,
            aimYaw: yaw - camYaw,
            aimPitch: pitch - camPitch
        };
    }

    // Frame fraction -> degrees off the axis. A positive aim is RIGHT of centre, and turning right
    // takes yaw down, hence the sign. The fov is the pose's own, which is what makes the fraction
    // mean the same thing on a tight close-up and on a room-wide shot.
    const ax = orbit.aim ?? defaultAim;
    const aimYaw = -Math.atan(ax * Math.tan((fovDeg * DEG) / 2)) / DEG;
    const radius = Math.max(orbit.radius ?? DEFAULT_ORBIT.radius, 0.05);
    const yaw = camYaw + aimYaw;
    const flat = Math.cos(camPitch * DEG) * radius;
    return {
        pivot: [
            px - Math.sin(yaw * DEG) * flat,
            py + Math.sin(camPitch * DEG) * radius,
            pz - Math.cos(yaw * DEG) * flat
        ],
        radius,
        yaw,
        pitch: camPitch,
        aimYaw,
        aimPitch: 0
    };
}

const cloneState = (s) => ({
    pivot: [...s.pivot], radius: s.radius, yaw: s.yaw, pitch: s.pitch,
    aimYaw: s.aimYaw, aimPitch: s.aimPitch
});

export class TourControls {
    // ---- what the Viewer reads every frame
    position = [0, 0, 0];
    yaw = 0;
    pitch = 0;

    // ---- what the Viewer writes, and this camera has no use for. Kept so the Viewer needs no
    //      branch: a tour never walks, so there is no region, no eye lock and no walking speed.
    enabled = false;
    free = false;
    walking = false;
    region = null;
    bounds = null;
    speedScale = 1;
    touchDegPerPx = 0.28;
    mouseDegPerPx = 0.1125;
    lockable = false;
    onUserMove = null;

    // ---- the tour page listens to these
    onArrive = null;        // a flight landed, and the arc is now live
    onInteract = null;      // the visitor grabbed the view (drag or wheel)

    // Where the subject sits across the frame when a point does not say, as a fraction of the
    // half-width from the centre. The page sets it from its own layout; 0 is the camera's axis.
    defaultAim = 0;

    _s = { pivot: [0, 0, 0], radius: 1, yaw: 0, pitch: 0, aimYaw: 0, aimPitch: 0 };
    _armedFov = 90;
    _home = null;
    _flight = null;
    _lock = null;           // the live arc, once a flight has landed
    _armed = null;          // the orbit options the next flight lands into
    _drag = null;
    _idle = 0;
    _wantRadius = null;

    constructor(surface) {
        this.surface = surface;
        this._listeners = [
            [surface, 'pointerdown', this._onPointerDown, { passive: false }],
            [surface, 'pointermove', this._onPointerMove, { passive: false }],
            [surface, 'pointerup', this._onPointerUp],
            [surface, 'pointercancel', this._onPointerUp],
            [surface, 'lostpointercapture', this._onPointerUp],
            [surface, 'wheel', this._onWheel, { passive: false }],
            [surface, 'blur', this._onPointerUp]
        ];
        for (const [el, type, fn, opts] of this._listeners) el.addEventListener(type, fn, opts);
    }

    destroy() {
        for (const [el, type, fn, opts] of this._listeners) el.removeEventListener(type, fn, opts);
    }

    setEnabled(on) {
        this.enabled = on;
        if (!on) this._onPointerUp();
    }

    // Pointer lock belongs to the walking viewer. Here the cursor stays: the rail beside the view
    // is half the interface, and a hidden cursor cannot reach it.
    setLockable() {}
    releaseLock() {}
    requestLock() {}

    get locked() {
        return false;
    }

    // ---- framing ------------------------------------------------------------------------------

    // called by Viewer.load(); `bounds` and `walk` belong to the walking viewer and are ignored
    setPose(start) {
        this._home = start;
        this.reset();
    }

    setHome(start) {
        this._home = start;
    }

    // The orbit options the NEXT flight lands into. The tour page sets them immediately before
    // viewer.flyTo(), so the arc, the sway and the zoom band arrive with the framing they belong
    // to rather than leaking from the point before.
    arm(orbit, fovDeg) {
        this._armed = { ...DEFAULT_ORBIT, ...(orbit ?? {}) };
        this._armedFov = fovDeg || 90;
    }

    flyTo(pose, seconds = FLY_SECONDS) {
        const goal = this._state(pose);
        this._flight = {
            from: cloneState(this._s),
            goal,
            yawDelta: shortestAngle(this._s.yaw, goal.yaw),
            t: 0,
            seconds: Math.max(seconds, 0.001)
        };
        this._lock = null;
        this._drag = null;
        this._wantRadius = null;
    }

    jumpTo(pose) {
        this._s = this._state(pose);
        this._flight = null;
        this._drag = null;
        this._wantRadius = null;
        this._engage();
        this._apply();
    }

    reset() {
        if (!this._home) return;
        this._armed = null;
        this._lock = null;
        this._flight = null;
        this._drag = null;
        this._wantRadius = null;
        this._s = this._state(this._home);
        this._apply();
    }

    get flying() {
        return !!this._flight;
    }

    // what the camera turns about, or will once the flight in progress has landed
    get pivot() {
        return [...(this._flight?.goal ?? this._s).pivot];
    }

    _state(pose) {
        return stateFromPose(pose, this._armed ?? {}, pose.fov ?? this._armedFov, this.defaultAim);
    }

    // true while a hand is on the view. The play run reads it and waits rather than pulling a
    // framing away from someone who is in the middle of looking at it.
    get grabbed() {
        return !!this._drag;
    }

    // pose readout for authoring, in the window's idiom: the target one unit ahead of the camera
    getPose(fov) {
        const y = this.yaw * DEG, p = this.pitch * DEG;
        const [x, h, z] = this.position;
        const dir = [-Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p)];
        const r = (v) => Math.round(v * 1000) / 1000;
        return {
            position: [r(x), r(h), r(z)],
            target: [r(x + dir[0]), r(h + dir[1]), r(z + dir[2])],
            fov: Math.round(fov)
        };
    }

    // How far ahead the camera is actually orbiting -- the number a tour point's `orbit.radius`
    // wants, once the framing looks right in the window.
    get radius() {
        return Math.round(this._s.radius * 1000) / 1000;
    }

    // ---- the frame ----------------------------------------------------------------------------

    update(dt) {
        dt = Math.min(dt, 0.1);

        if (this._flight) {
            const f = this._flight;
            f.t = Math.min(1, f.t + dt / f.seconds);
            const k = easeInOutCubic(f.t);
            const a = f.from, b = f.goal;
            for (let i = 0; i < 3; i++) this._s.pivot[i] = lerp(a.pivot[i], b.pivot[i], k);
            this._s.radius = lerp(a.radius, b.radius, k);
            this._s.yaw = a.yaw + f.yawDelta * k;
            this._s.pitch = lerp(a.pitch, b.pitch, k);
            // the aim travels with the flight too, so a point framed tight and one framed wide
            // hand the subject over to each other instead of snapping on arrival
            this._s.aimYaw = lerp(a.aimYaw, b.aimYaw, k);
            this._s.aimPitch = lerp(a.aimPitch, b.aimPitch, k);
            this._apply();
            if (f.t >= 1) {
                this._flight = null;
                this._engage();
                this.onArrive?.();
            }
            return;
        }

        if (!this._lock) {
            this._apply();
            return;
        }

        // the wheel sets a radius to head for; the camera eases onto it, so a notch is a glide
        if (this._wantRadius !== null) {
            this._s.radius += (this._wantRadius - this._s.radius) * (1 - Math.exp(-dt * ZOOM_BLEND));
            if (Math.abs(this._wantRadius - this._s.radius) < 1e-4) {
                this._s.radius = this._wantRadius;
                this._wantRadius = null;
            }
        }

        this._idle += dt;
        if (!this._drag && this._idle >= IDLE_BEFORE_SWAY) this._sway(dt);
        this._apply();
    }

    // Pendulum sway inside the idle window, eased down toward each turning point so the reversal
    // is gentle. The 15% floor keeps it from stalling; OUTSIDE the window -- a drag left it there,
    // or a one-sided arc landed it there -- it runs at full speed until it is back inside.
    _sway(dt) {
        const l = this._lock;
        if (l.mode === 'none') return;
        if (l.mode === 'spin') {
            this._s.yaw += l.dir * l.speed * dt;
            return;
        }
        const offset = shortestAngle(l.centerYaw, this._s.yaw);
        if (offset >= l.swayMax) l.dir = -1;
        else if (offset <= l.swayMin) l.dir = 1;
        const inside = offset >= l.swayMin && offset <= l.swayMax;
        const edge = inside ? Math.min(offset - l.swayMin, l.swayMax - offset) : Infinity;
        const t = clamp(edge / l.ease, 0, 1);
        this._s.yaw += l.dir * l.speed * (0.15 + 0.85 * (t * t * (3 - 2 * t))) * dt;
    }

    // Arm the arc from where the flight actually LANDED, so every limit is measured against the
    // authored framing rather than against whatever the camera was doing before it.
    _engage() {
        const o = this._armed ?? DEFAULT_ORBIT;
        const raw = o.arc ?? DEFAULT_ORBIT.arc;
        const lo = Math.min(raw[0], raw[1]);
        const hi = Math.max(raw[0], raw[1]);
        // The idle window is half the arc and centred on the LANDING yaw, not on the middle of the
        // arc, so the authored framing is always part of the resting motion. Where that falls
        // outside a one-sided arc, SHIFT it in rather than shrink it -- it keeps its width.
        const half = Math.min(o.amplitude ?? (hi - lo) / 4, (hi - lo) / 2);
        let sLo = -half, sHi = half;
        if (sLo < lo) { sHi += lo - sLo; sLo = lo; }
        if (sHi > hi) { sLo -= sHi - hi; sHi = hi; }
        this._lock = {
            mode: o.mode ?? 'sway',
            speed: o.speed ?? DEFAULT_ORBIT.speed,
            ease: o.ease ?? DEFAULT_ORBIT.ease,
            dir: o.direction === -1 || o.direction === 'left' ? -1 : 1,
            centerYaw: this._s.yaw,
            yawMin: lo,
            yawMax: hi,
            swayMin: Math.max(sLo, lo),
            swayMax: Math.min(sHi, hi),
            pitchMin: Math.max(this._s.pitch - PITCH_BAND, PITCH_FLOOR),
            pitchMax: Math.min(this._s.pitch + PITCH_BAND, PITCH_CEIL),
            rMin: this._s.radius * ZOOM_IN,
            rMax: this._s.radius * ZOOM_OUT
        };
        this._idle = 0;
    }

    _apply() {
        const l = this._lock;
        if (l && l.mode !== 'spin') {
            const held = soften(shortestAngle(l.centerYaw, this._s.yaw), l.yawMin, l.yawMax, SOFT_OVERSHOOT);
            this._s.yaw = l.centerYaw + held;
        }
        if (l) {
            this._s.pitch = soften(this._s.pitch, l.pitchMin, l.pitchMax, SOFT_OVERSHOOT * 0.6);
            this._s.radius = clamp(this._s.radius, l.rMin, l.rMax);
        }
        // the orbit angles put the eye on its circle round the pivot; the aim offset turns the
        // head back to the authored framing, so the subject holds its place in the frame
        const y = this._s.yaw * DEG, p = this._s.pitch * DEG;
        const flat = Math.cos(p) * this._s.radius;
        this.position[0] = this._s.pivot[0] + Math.sin(y) * flat;
        this.position[1] = this._s.pivot[1] - Math.sin(p) * this._s.radius;
        this.position[2] = this._s.pivot[2] + Math.cos(y) * flat;
        this.yaw = this._s.yaw - this._s.aimYaw;
        this.pitch = this._s.pitch - this._s.aimPitch;
    }

    // ---- input ---------------------------------------------------------------------------------
    // Dragging turns the OBJECT, not the head: right takes the yaw offset NEGATIVE, exactly as the
    // Bluedio viewer's arcs are authored against. A flight in progress is not interruptible -- a
    // point the visitor asked for lands on the framing it was authored at, and only then is it theirs.

    _grabbable(e) {
        return this.enabled && !this._flight && !e.target.closest('button, .tour-rail, .tour-gate');
    }

    _onPointerDown = (e) => {
        if (!this._grabbable(e) || (e.pointerType !== 'touch' && e.button !== 0)) return;
        this._drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
        this.surface.setPointerCapture?.(e.pointerId);
        this.surface.classList.add('is-dragging');
        this._idle = 0;
        this.onInteract?.();
        e.preventDefault();
    };

    _onPointerMove = (e) => {
        if (!this._drag || e.pointerId !== this._drag.id) return;
        const sens = e.pointerType === 'touch' ? this.touchDegPerPx : DRAG_DEG_PER_PX;
        this._s.yaw -= (e.clientX - this._drag.x) * sens;
        this._s.pitch -= (e.clientY - this._drag.y) * sens;
        this._drag.x = e.clientX;
        this._drag.y = e.clientY;
        this._idle = 0;
    };

    _onPointerUp = (e) => {
        if (this._drag && (!e || e.pointerId === this._drag.id)) {
            this._drag = null;
            this.surface.classList.remove('is-dragging');
            this._idle = 0;
        }
    };

    _onWheel = (e) => {
        if (!this.enabled || this._flight || !this._lock) return;
        e.preventDefault();
        const lines = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
        const from = this._wantRadius ?? this._s.radius;
        this._wantRadius = clamp(from * (1 + e.deltaY * lines * WHEEL_GAIN), this._lock.rMin, this._lock.rMax);
        this._idle = 0;
        this.onInteract?.();
    };
}
