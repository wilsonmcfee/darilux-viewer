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

import { offsetAt } from './room-bounds.js';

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

// Nothing here starts, stops or turns round at full speed. A move that takes over from another -- the
// idle sway, a drag, a flight cut short by a second click -- begins at the speed the first one had and
// lets it run out. Seconds, each the time constant of an exponential.
const CARRY = 0.22;             // what a flight inherits
const SWAY_BLEND = 0.5;         // the sway coming up to speed, and round its turning points
const COAST = 0.16;             // the view after a drag lets go
const COAST_MOST = 60;          // degrees a second

// How far a speed inherited at the start of a flight has carried it, `t` seconds in and a fraction `k` of
// the way along. The fraction left takes it back out again, so the flight still lands exactly where it should.
export const carried = (speed, t, k) => speed * CARRY * (1 - Math.exp(-t / CARRY)) * (1 - k);

export const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const shortestAngle = (from, to) => ((((to - from) % 360) + 540) % 360) - 180;
const FLIGHT_SAMPLES = 72;      // points a flight's path is checked at before it starts
const WAY_SAMPLES = 240;        // moments its length is measured at

// `way[i]` is how much of a flight is behind the eye at moment i. Read it at time fraction t, and backwards.
const coveredAt = (way, t) => {
    const f = clamp(t, 0, 1) * WAY_SAMPLES, i = Math.min(Math.floor(f), WAY_SAMPLES - 1);
    return way[i] + (way[i + 1] - way[i]) * (f - i);
};
const whenAt = (way, s) => {
    let i = 0;
    while (i < WAY_SAMPLES - 1 && way[i + 1] < s) i++;
    const d = way[i + 1] - way[i];
    return clamp((i + (d > 1e-12 ? clamp((s - way[i]) / d, 0, 1) : 1)) / WAY_SAMPLES, 0, 1);
};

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

// `s` moved on by its numbers' speeds, each run through `f`
const NUMBERS = ['radius', 'yaw', 'pitch', 'aimYaw', 'aimPitch'];
function drift(s, speed, f) {
    if (!speed) return s;
    s.pivot = s.pivot.map((v, i) => v + f(speed.pivot[i]));
    for (const key of NUMBERS) s[key] += f(speed[key]);
    return s;
}

// where the eye stands for an orbit state
function eyeOf(s, yaw = s.yaw, pitch = s.pitch, radius = s.radius) {
    const y = yaw * DEG, p = pitch * DEG;
    const flat = Math.cos(p) * radius;
    return [s.pivot[0] + Math.sin(y) * flat, s.pivot[1] - Math.sin(p) * radius, s.pivot[2] + Math.cos(y) * flat];
}

// The state a fraction k along a flight. The aim travels with it too, so a point framed tight and one
// framed wide hand the subject over to each other instead of snapping on arrival.
function between(a, b, yawDelta, k) {
    return {
        pivot: a.pivot.map((v, i) => lerp(v, b.pivot[i], k)),
        radius: lerp(a.radius, b.radius, k),
        yaw: a.yaw + yawDelta * k,
        pitch: lerp(a.pitch, b.pitch, k),
        aimYaw: lerp(a.aimYaw, b.aimYaw, k),
        aimPitch: lerp(a.aimPitch, b.aimPitch, k)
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
    _glide = null;          // what is left of a drag's speed after it let go
    _idle = 0;
    _wantRadius = null;
    _room = null;           // RoomBounds: the air the camera may occupy; null for no limit
    _off = [0, 0, 0];       // what carries the flight in progress round whatever is in its way
    _speed = null;          // how fast each number of the state is changing, per second
    _offSpeed = [0, 0, 0];  // and how fast the bend is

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

    // The room's measured edges (room-bounds.js), or null for none. They arrive with the scan, so a
    // point may already be framed: its arc is measured again.
    setRoom(room) {
        this._room = room ?? null;
        if (this._lock) {
            Object.assign(this._s, cloneState(this._lock.landing));
            this._fence();
        }
    }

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
        const from = cloneState(this._s);
        const yawDelta = shortestAngle(this._s.yaw, goal.yaw);
        const f = { from, goal, yawDelta, speed: this._speed, t: 0, seconds: Math.max(seconds, 0.001), gap: null, bend: null };
        if (this._room) {
            // The arc is chosen for how it looks, and knows nothing of what stands in the room. Walk it
            // through first, from where the eye really is, and bend it round anything in the way.
            const start = eyeOf(from);
            f.gap = start.map((v, a) => this.position[a] - v);
            f.offSpeed = this._offSpeed;
            f.way = this._measure(f);
            f.bend = this._room.bend(Array.from({ length: FLIGHT_SAMPLES + 1 }, (_, i) => this._eyeAlong(f, whenAt(f.way, i / FLIGHT_SAMPLES))));
        }
        this._flight = f;
        this._lock = null;
        this._drag = null;
        this._wantRadius = null;
    }

    // What is added to the eye at time fraction t of a flight before anything stands in its way: a camera
    // held off its arc, by a wall or a flight cut short, hands that gap back early on, and the speed it was
    // closing or opening at runs out like every other.
    _lead(f, t) {
        const k = easeInOutCubic(t), left = Math.max(0, 1 - 2 * k), e = left * left * (3 - 2 * left);
        return f.gap.map((v, a) => v * e + carried(f.offSpeed[a], t * f.seconds, k));
    }

    _eyeAlong(f, t) {
        const o = this._lead(f, t);
        return eyeOf(this._along(f, t, easeInOutCubic(t))).map((v, a) => v + o[a]);
    }

    // How much of its whole distance the eye has covered at each moment of a flight. The way is checked, and
    // bent, at places evenly spaced along it: evenly spaced in time they would bunch at the two ends, and
    // evenly spaced in k they would miss all that an inherited speed does before k has begun to move.
    _measure(f) {
        const way = [0];
        for (let i = 1, p = this._eyeAlong(f, 0); i <= WAY_SAMPLES; i++) {
            const q = this._eyeAlong(f, i / WAY_SAMPLES);
            way.push(way[i - 1] + Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]));
            p = q;
        }
        const all = way[WAY_SAMPLES];
        return way.map((v, i) => (all > 1e-6 ? v / all : easeInOutCubic(i / WAY_SAMPLES)));
    }

    // the state at time fraction t of a flight, which is the fraction k of the way
    _along(f, t, k) {
        return drift(between(f.from, f.goal, f.yawDelta, k), f.speed, (v) => carried(v, t * f.seconds, k));
    }

    jumpTo(pose) {
        this._s = this._state(pose);
        this._speed = null;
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
        this._speed = null;
        this._apply();
    }

    get flying() {
        return !!this._flight;
    }

    // what the camera is turning about at this moment, on the way or not
    get subject() {
        return [...this._s.pivot];
    }

    // what the camera turns about, or will once the flight in progress has landed
    get pivot() {
        return [...(this._flight?.goal ?? this._s).pivot];
    }

    _state(pose) {
        return stateFromPose(pose, this._armed ?? {}, pose.fov ?? this._armedFov, this.defaultAim);
    }

    // Where a camera at rest is on its arc: degrees from the authored view, and which way it is going. Null as
    // soon as the visitor has it anywhere off that path, which is where the pictures of plates.js were taken.
    get resting() {
        const l = this._lock, s = this._s;
        if (!l || l.mode !== 'sway' || this._flight || this._drag || this._glide || this._wantRadius !== null) return null;
        if (Math.abs(s.pitch - l.landing.pitch) > 1e-3 || Math.abs(s.radius / l.landing.radius - 1) > 1e-4) return null;
        return { offset: shortestAngle(l.centerYaw, s.yaw), heading: l.going ? Math.sign(l.going) : l.dir };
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
        const was = cloneState(this._s), off = [...this._off];
        this._advance(dt);
        if (!(dt > 0)) return;
        this._offSpeed = this._flight ? this._off.map((v, a) => (v - off[a]) / dt) : [0, 0, 0];
        const now = this._s;
        this._speed = { pivot: now.pivot.map((v, i) => (v - was.pivot[i]) / dt) };
        for (const key of NUMBERS) this._speed[key] = (now[key] - was[key]) / dt;
    }

    _advance(dt) {
        if (this._flight) {
            const f = this._flight;
            f.t = Math.min(1, f.t + dt / f.seconds);
            const k = easeInOutCubic(f.t);
            this._s = this._along(f, f.t, k);
            if (f.gap) {
                const lead = this._lead(f, f.t), bend = f.bend ? offsetAt(f.bend, coveredAt(f.way, f.t)) : null;
                this._off = lead.map((v, a) => v + (bend ? bend[a] : 0));
            } else this._off = [0, 0, 0];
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
        if (this._drag) {
            // the hand's speed, over the last few frames: what the view keeps when it lets go
            const d = this._drag, k = 1 - Math.exp(-dt / 0.04);
            d.vYaw += (d.yaw / dt - d.vYaw) * k;
            d.vPitch += (d.pitch / dt - d.vPitch) * k;
            d.yaw = d.pitch = 0;
        } else {
            this._coast(dt);
            this._sway(dt);
        }
        this._apply();
    }

    // A drag that lets go while still moving slows to a stop rather than meeting one.
    _coast(dt) {
        const c = this._glide;
        if (!c) return;
        const run = COAST * (1 - Math.exp(-dt / COAST)), keep = Math.exp(-dt / COAST);
        this._s.yaw += c.yaw * run;
        this._s.pitch += c.pitch * run;
        c.yaw *= keep;
        c.pitch *= keep;
        if (Math.hypot(c.yaw, c.pitch) < 0.05) this._glide = null;
    }

    // Pendulum sway inside the idle window, eased down toward each turning point so the reversal
    // is gentle. The 15% floor keeps it from stalling; OUTSIDE the window -- a drag left it there,
    // or a one-sided arc landed it there -- it runs at full speed until it is back inside. The speed
    // is always blended to, never set, so it comes up from rest, dies away under a hand on the wheel,
    // and passes through zero as it turns round.
    _sway(dt) {
        const l = this._lock;
        if (l.mode === 'none') return;
        const want = this._idle >= IDLE_BEFORE_SWAY ? this._swaySpeed(l) : 0;
        l.going += (want - l.going) * (1 - Math.exp(-dt / SWAY_BLEND));
        this._s.yaw += l.going * dt;
    }

    _swaySpeed(l) {
        if (l.mode === 'spin') return l.dir * l.speed;
        const offset = shortestAngle(l.centerYaw, this._s.yaw);
        if (offset >= l.swayMax) l.dir = -1;
        else if (offset <= l.swayMin) l.dir = 1;
        const inside = offset >= l.swayMin && offset <= l.swayMax;
        const edge = inside ? Math.min(offset - l.swayMin, l.swayMax - offset) : Infinity;
        const t = clamp(edge / l.ease, 0, 1);
        return l.dir * l.speed * (0.15 + 0.85 * (t * t * (3 - 2 * t)));
    }

    // Arm the arc from where the flight actually LANDED, so every limit is measured against the
    // authored framing rather than against whatever the camera was doing before it.
    _engage() {
        const o = this._armed ?? DEFAULT_ORBIT;
        const raw = o.arc ?? DEFAULT_ORBIT.arc;
        const lo = Math.min(raw[0], raw[1]);
        const hi = Math.max(raw[0], raw[1]);
        this._lock = {
            mode: o.mode ?? 'sway',
            speed: o.speed ?? DEFAULT_ORBIT.speed,
            ease: o.ease ?? DEFAULT_ORBIT.ease,
            dir: o.direction === -1 || o.direction === 'left' ? -1 : 1,
            going: 0,       // degrees a second, now
            amplitude: o.amplitude ?? (hi - lo) / 4,
            landing: cloneState(this._s),
            arc: [lo, hi],
            centerYaw: this._s.yaw
        };
        this._fence();
        this._idle = 0;
        this._glide = null;
    }

    // The live limits of a point: the authored arc, pitch band and zoom, each cut back to what stays
    // inside the room from its landing view. The elastic give past an edge is cut back with it, so a
    // drag still meets something soft and never something solid.
    _fence() {
        const l = this._lock, s = l.landing, room = this._room;
        let [lo, hi] = l.arc;
        l.giveMin = l.giveMax = SOFT_OVERSHOOT;
        l.pitchGiveMin = l.pitchGiveMax = SOFT_OVERSHOOT * 0.6;
        l.pitchMin = Math.max(s.pitch - PITCH_BAND, PITCH_FLOOR);
        l.pitchMax = Math.min(s.pitch + PITCH_BAND, PITCH_CEIL);
        l.rMin = s.radius * ZOOM_IN;
        l.rMax = s.radius * ZOOM_OUT;
        l.least = 0;
        l.good = { yaw: s.yaw, pitch: s.pitch, radius: s.radius };
        if (room) {
            // an authored view is the author's call, however close it stands: it sets its own limit
            l.least = Math.min(0, room.distanceAt(...eyeOf(s)) - 1e-3);
            // [edge, give] for a turn from 0 to `end` that may overshoot by `give`
            const cut = (end, give, at) => {
                const sign = Math.sign(end);
                if (!sign) return [end, give];
                const got = Math.abs(room.reach(end + sign * give, at, l.least));
                if (got >= Math.abs(end) + give - 1e-6) return [end, give];
                // never further than was asked for: what the room allows past that is give
                const edge = Math.min(Math.abs(end), got - Math.min(give, got / 2));
                return [sign * edge, Math.min(give, got - edge)];
            };
            const turn = (d) => eyeOf(s, s.yaw + d);
            const tilt = (d) => eyeOf(s, s.yaw, s.pitch + d);
            if (l.mode !== 'spin') {
                if (lo < 0) [lo, l.giveMin] = cut(lo, l.giveMin, turn);
                if (hi > 0) [hi, l.giveMax] = cut(hi, l.giveMax, turn);
            }
            let d;
            [d, l.pitchGiveMin] = cut(Math.min(l.pitchMin - s.pitch, 0), l.pitchGiveMin, tilt);
            l.pitchMin = s.pitch + d;
            [d, l.pitchGiveMax] = cut(Math.max(l.pitchMax - s.pitch, 0), l.pitchGiveMax, tilt);
            l.pitchMax = s.pitch + d;
            const zoom = (dr) => eyeOf(s, s.yaw, s.pitch, s.radius + dr);
            l.rMin = s.radius + room.reach(l.rMin - s.radius, zoom, l.least);
            l.rMax = s.radius + room.reach(l.rMax - s.radius, zoom, l.least);
        }
        // The idle window is half the arc and centred on the LANDING yaw, not on the middle of the
        // arc, so the authored framing is always part of the resting motion. Where that falls
        // outside a one-sided arc, SHIFT it in rather than shrink it -- it keeps its width.
        const half = Math.min(l.amplitude, (hi - lo) / 2);
        let sLo = -half, sHi = half;
        if (sLo < lo) { sHi += lo - sLo; sLo = lo; }
        if (sHi > hi) { sLo -= sHi - hi; sHi = hi; }
        l.yawMin = lo;
        l.yawMax = hi;
        l.swayMin = Math.max(sLo, lo);
        l.swayMax = Math.min(sHi, hi);
    }

    _apply() {
        const l = this._lock;
        if (l && l.mode !== 'spin') {
            const turned = shortestAngle(l.centerYaw, this._s.yaw);
            const held = soften(turned, l.yawMin, l.yawMax, turned > 0 ? l.giveMax : l.giveMin);
            this._s.yaw = l.centerYaw + held;
        }
        if (l) {
            this._s.pitch = soften(this._s.pitch, l.pitchMin, l.pitchMax, this._s.pitch > l.pitchMax ? l.pitchGiveMax : l.pitchGiveMin);
            this._s.radius = clamp(this._s.radius, l.rMin, l.rMax);
        }
        // the orbit angles put the eye on its circle round the pivot; the aim offset turns the
        // head back to the authored framing, so the subject holds its place in the frame
        if (l && this._room) this._inside();
        let eye = eyeOf(this._s);
        if (this._flight) eye = eye.map((v, i) => v + this._off[i]);
        for (let i = 0; i < 3; i++) this.position[i] = eye[i];
        this.yaw = this._s.yaw - this._s.aimYaw;
        this.pitch = this._s.pitch - this._s.aimPitch;
    }

    // The last word on where the camera may be. The limits in _fence() are each measured alone; a drag
    // to the end of the arc, tilted and zoomed out, can still reach a corner none of them saw. There the
    // camera stops at the edge and slides: each of turn, tilt and zoom goes as far as it can by itself
    // from the last good view, so it never jumps and never sticks while there is a way along.
    _inside() {
        const s = this._s, l = this._lock, room = this._room, ok = l.good;
        const clear = (t) => room.distanceAt(...eyeOf(s, t.yaw, t.pitch, t.radius)) >= l.least;
        const goal = { yaw: s.yaw, pitch: s.pitch, radius: s.radius };
        if (!clear(goal)) {
            const now = { ...ok };
            for (const axis of ['yaw', 'pitch', 'radius']) {
                const from = now[axis], by = goal[axis] - from;
                if (!by) continue;
                let k = 0, stop = 1;
                for (let n = 1; n <= 4 && stop === 1; n++) {
                    if (clear({ ...now, [axis]: from + (by * n) / 4 })) k = n / 4; else stop = n / 4;
                }
                if (k < 1) for (let n = 0; n < 7; n++) {
                    const mid = (k + stop) / 2;
                    if (clear({ ...now, [axis]: from + by * mid })) k = mid; else stop = mid;
                }
                now[axis] = from + by * k;
                if (k < 1 && axis === 'yaw' && !this._drag) {
                    l.dir = by > 0 ? -1 : 1;        // the sway turns back here
                    l.going = 0;
                    this._glide = null;
                }
                if (k < 1 && axis === 'radius') this._wantRadius = null;
            }
            Object.assign(s, now);
        }
        l.good = { yaw: s.yaw, pitch: s.pitch, radius: s.radius };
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
        // turned since the last frame, and how fast that is
        this._drag = { id: e.pointerId, x: e.clientX, y: e.clientY, yaw: 0, pitch: 0, vYaw: 0, vPitch: 0 };
        this._glide = null;
        if (this._lock) this._lock.going = 0;
        this.surface.setPointerCapture?.(e.pointerId);
        this.surface.classList.add('is-dragging');
        this._idle = 0;
        this.onInteract?.();
        e.preventDefault();
    };

    _onPointerMove = (e) => {
        if (!this._drag || e.pointerId !== this._drag.id) return;
        const sens = e.pointerType === 'touch' ? this.touchDegPerPx : DRAG_DEG_PER_PX;
        const yaw = -(e.clientX - this._drag.x) * sens, pitch = -(e.clientY - this._drag.y) * sens;
        this._s.yaw += yaw;
        this._s.pitch += pitch;
        this._drag.yaw += yaw;
        this._drag.pitch += pitch;
        this._drag.x = e.clientX;
        this._drag.y = e.clientY;
        this._idle = 0;
    };

    _onPointerUp = (e) => {
        if (this._drag && (!e || e.pointerId === this._drag.id)) {
            const { vYaw, vPitch } = this._drag, k = Math.min(1, COAST_MOST / (Math.hypot(vYaw, vPitch) || 1));
            this._glide = { yaw: vYaw * k, pitch: vPitch * k };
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

// What a point will really get in its room, for an authoring page: is its view inside, and how much of
// the swing, tilt and zoom it asks for is allowed there? It lands a camera of its own on the point and
// reads the limits off it, so the answer cannot drift from what a visitor meets.
//
//   room   RoomBounds (room-bounds.js), or null: everything asked for is allowed
//   aim    the rig's defaultAim, for a point with no pivot of its own
//
// Angles are degrees from the authored view, radius is in world units, clearance is metres to the edge
// of where a camera may be (negative: outside). `trimmed` names what the room cut back.
export function checkView(room, pose, orbit = {}, { fov = 90, aim = 0 } = {}) {
    const land = (r) => {
        const rig = new TourControls({ addEventListener() {} });
        rig.defaultAim = aim;
        rig.setRoom(r);
        rig.arm(orbit, pose.fov ?? fov);
        rig.jumpTo(pose);
        const l = rig._lock, s = l.landing;
        return {
            arc: [l.yawMin, l.yawMax],
            sway: [l.swayMin, l.swayMax],
            pitch: [l.pitchMin - s.pitch, l.pitchMax - s.pitch],
            radius: [l.rMin, l.rMax]
        };
    };
    const asked = land(null), got = room ? land(room) : asked;
    const clearance = room ? room.distanceAt(...pose.position) : Infinity;
    const trimmed = ['arc', 'pitch', 'radius'].filter((k) => got[k].some((v, i) => Math.abs(v - asked[k][i]) > 1e-3));
    return { inside: clearance >= 0, clearance, ...got, asked, trimmed };
}
