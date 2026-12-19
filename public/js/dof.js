// Synthetic recapture: a virtual lens on the splat camera, so a tour point can rack focus onto its
// subject and let the room behind it fall soft -- the look authored in the lens tool
// (C:\3dgs-assets\studio-b-dof, Spark), rebuilt for this viewer's PlayCanvas renderer.
//
// HOW. A splat is a 3D Gaussian; blurring it is widening it. A point at view depth d, with the lens
// focused at F, images as a disc whose world-space spread at that depth is
//
//     blur = T * max(0, |d - F| - band * d)        T = tan(apertureAngle / 2) = D / 4F
//
// (the lens tool's thin-lens mapping, with D = lensMm * isolation / fNumber). That is Spark's
// screen-space term multiplied back out by d / focal_px, which is why it can be applied to the
// splat's 3D scale instead: adding blur^2 to every axis's variance is isotropic, so it survives any
// rotation, and projects to the same screen-space widening Spark adds. The band is the lens tool's
// focus band: a slab of fractional depth around F that stays fully sharp, so a subject keeps its
// front and back faces. Opacity is scaled down by the growth in footprint area, as Spark does, so
// a defocused splat spreads rather than brightens.
//
// WHERE. The engine exposes one per-splat hook, the `gsplatModifyVS` chunk. Two renderers draw
// a unified scene, and both call that hook every frame at draw time:
//   - WebGL2 (raster, CPU sort): a vertex shader that takes its chunks and uniforms from
//     app.scene.gsplat.material -- public API, nothing patched.
//   - WebGPU (raster, GPU sort): a compute "projector" whose uniform block is a FIXED list, so a
//     page cannot hand it a focus distance. This module adds one vec4 to that list on the live
//     projector and gives the projector the WGSL hook directly, so no other shader sees it.
//     That is the only reach past the public API, it is feature-checked, and if the engine's
//     shape has moved it warns once and the room renders sharp -- the lens is lost, never the
//     room. Re-check on every PlayCanvas bump: grep the engine for `_projectorUniformBufferFormat`,
//     `_updateMaterial` and `_destroyProjectorComputes` in gsplat-projector.js.
//
// The per-splat work is a dozen flops in a pass that already runs, and the lens is skipped
// entirely (w = 0) whenever it is fully open, so a room without a lens pays nothing.

import * as pc from 'playcanvas';

const SENSOR_H_MM = 24;          // full frame; the lens is read off the VERTICAL field of view
const FOCUS_TAU = 0.28;          // seconds: a focus pull is quicker than the iris behind it
const IRIS_TAU = 0.5;
const SHARP = 0;                 // aperture "strength" of a closed-down lens

const GLSL = /* glsl */ `
uniform vec4 dof_params;   // x: T, y: focus (scene units), z: band, w: on
uniform vec3 dof_camPos;
uniform vec3 dof_camDir;   // unit, the way the camera looks
float dofComp = 1.0;
void modifySplatCenter(inout vec3 center) {
}
void modifySplatRotationScale(vec3 originalCenter, vec3 modifiedCenter, inout vec4 rotation, inout vec3 scale) {
    dofComp = 1.0;
    if (dof_params.w < 0.5) return;
    float d = max(dot(modifiedCenter - dof_camPos, dof_camDir), 1e-4);
    float b = dof_params.x * max(0.0, abs(d - dof_params.y) - dof_params.z * d);
    if (b <= 0.0) return;
    vec3 s2 = scale * scale;
    vec3 n2 = s2 + b * b;
    // footprint area ~ the product of the two largest variances; adding b^2 keeps their order
    float a0 = s2.x * s2.y * s2.z / max(min(s2.x, min(s2.y, s2.z)), 1e-20);
    float a1 = n2.x * n2.y * n2.z / max(min(n2.x, min(n2.y, n2.z)), 1e-20);
    dofComp = sqrt(a0 / max(a1, 1e-20));
    scale = sqrt(n2);
}
void modifySplatColor(vec3 center, inout vec4 color) {
    color.a *= dofComp;
}
`;

const WGSL = /* wgsl */ `
var<private> dofComp: f32 = 1.0;
fn modifySplatCenter(center: ptr<function, vec3f>) {
}
fn modifySplatRotationScale(originalCenter: vec3f, modifiedCenter: vec3f, rotation: ptr<function, vec4f>, scale: ptr<function, vec3f>) {
    dofComp = 1.0;
    let p = uniforms.dof_params;
    if (p.w < 0.5) { return; }
    // cameraDirection is the camera's own axis; the depth's sign does not matter, behind is culled
    let d = max(abs(dot(modifiedCenter - uniforms.cameraPosition, uniforms.cameraDirection)), 1e-4);
    let b = p.x * max(0.0, abs(d - p.y) - p.z * d);
    if (b <= 0.0) { return; }
    let s2 = (*scale) * (*scale);
    let n2 = s2 + vec3f(b * b);
    let a0 = s2.x * s2.y * s2.z / max(min(s2.x, min(s2.y, s2.z)), 1e-20);
    let a1 = n2.x * n2.y * n2.z / max(min(n2.x, min(n2.y, n2.z)), 1e-20);
    dofComp = sqrt(a0 / max(a1, 1e-20));
    *scale = sqrt(n2);
}
fn modifySplatColor(center: vec3f, color: ptr<function, vec4f>) {
    (*color).a = (*color).a * dofComp;
}
`;

// a lens as authored on a tour point, filled in
// lensMm null = the lens the framing implies (the viewer's field of view, see lensMm()); a number
// sizes the PUPIL as if shot on that lens, while the framing stays the pose's. It is how a look
// set in the lens tool, which frames by focal length, carries over to a pose framed by fov.
const DEFAULTS = { fNumber: 2, isolation: 8, band: 0.2, focus: 1, unitsPerMetre: 1, lensMm: null };

export class DepthOfField {
    // what the lens is easing toward, and where it is now. `open` is 0 (closed: all sharp) .. 1
    // (the authored stop); easing it rather than the f-number lets "no lens" be reached smoothly.
    target = { ...DEFAULTS, open: SHARP };
    current = { ...DEFAULTS, open: SHARP };
    state = 'pending';           // 'ready' | 'pending' | 'unsupported'

    constructor(app, cameraEntity) {
        this.app = app;
        this.camera = cameraEntity;
        this.webgpu = app.graphicsDevice.isWebGPU;
        this.params = new Float32Array(4);
        this.camPos = new Float32Array(3);
        this.camDir = new Float32Array(3);
        this._lastKey = '';
        this._seek = 0;

        const material = app.scene.gsplat?.material;
        if (!material?.getShaderChunks || !material.setParameter) {
            this._unsupported('app.scene.gsplat.material has no shader chunks');
            return;
        }
        this.material = material;
        if (!this.webgpu) {
            material.getShaderChunks(pc.SHADERLANGUAGE_GLSL).set('gsplatModifyVS', GLSL);
            material.update();
            this.state = 'ready';
        }
        this._write(true);
    }

    // aim the lens: a filled-in lens block, or null to close down to all-sharp
    set(lens, { snap = false } = {}) {
        if (lens) Object.assign(this.target, { lensMm: null }, lens, { open: 1 });
        else this.target.open = SHARP;
        if (snap) Object.assign(this.current, this.target);
    }

    get active() {
        return this.current.open > 1e-3 || this.target.open > 0;
    }

    update(dt) {
        if (this.state === 'unsupported') return;
        if (this.webgpu && this.state !== 'ready') this._patchProjector();

        const c = this.current, t = this.target;
        dt = Math.min(dt, 0.1);
        const kF = 1 - Math.exp(-dt / FOCUS_TAU);
        const kI = 1 - Math.exp(-dt / IRIS_TAU);
        c.focus += (t.focus - c.focus) * kF;
        c.band += (t.band - c.band) * kF;
        c.open += (t.open - c.open) * kI;
        if (Math.abs(t.open - c.open) < 1e-3) c.open = t.open;
        // f-number and isolation ease in stops, as the lens tool's do
        c.fNumber = 2 ** (Math.log2(c.fNumber) + (Math.log2(t.fNumber) - Math.log2(c.fNumber)) * kI);
        c.isolation = 2 ** (Math.log2(c.isolation) + (Math.log2(t.isolation) - Math.log2(c.isolation)) * kI);
        c.unitsPerMetre = t.unitsPerMetre;
        c.lensMm = t.lensMm;
        this._write(false);
    }

    // The lens currently on the camera, in 35 mm terms: the framing is the viewer's field of view,
    // so the focal length follows from it rather than being authored beside it.
    lensMm() {
        const cam = this.camera.camera;
        const w = this.app.graphicsDevice.width, h = this.app.graphicsDevice.height;
        const vfov = cam.horizontalFov
            ? 2 * Math.atan(Math.tan((cam.fov * Math.PI) / 360) * (h / Math.max(w, 1)))
            : (cam.fov * Math.PI) / 180;
        return (SENSOR_H_MM / 2) / Math.tan(vfov / 2);
    }

    // T = tan(apertureAngle / 2) = D / 4F, with D and F in metres (the lens tool's mapAperture)
    _tan() {
        const c = this.current;
        const focusM = Math.max(0.2, c.focus / (c.unitsPerMetre || 1));
        const pupilM = ((c.lensMm || this.lensMm()) * c.isolation) / c.fNumber / 1000;
        return (pupilM / (4 * focusM)) * c.open;
    }

    _write(force) {
        if (!this.material) return;
        const on = this.current.open > 1e-3;
        const p = this.params;
        p[0] = on ? this._tan() : 0;
        p[1] = this.current.focus;
        p[2] = this.current.band;
        p[3] = on ? 1 : 0;
        const m = this.camera.getWorldTransform();
        const pos = this.camera.getPosition();
        const fwd = m.getZ(new pc.Vec3()).normalize().mulScalar(-1);
        this.camPos[0] = pos.x; this.camPos[1] = pos.y; this.camPos[2] = pos.z;
        this.camDir[0] = fwd.x; this.camDir[1] = fwd.y; this.camDir[2] = fwd.z;
        this.material.setParameter('dof_params', p);
        this.material.setParameter('dof_camPos', this.camPos);
        this.material.setParameter('dof_camDir', this.camDir);
        // the WebGL2 renderer copies the material only once it is flagged changed -- update() is the
        // flag in both engine versions in use (2.21 sets `dirty`, 2.22 bumps a version and makes
        // `dirty` read-only). Skip it while nothing moves, so a still, sharp room costs no copy.
        const key = on ? `${p[0].toFixed(6)}|${p[1].toFixed(4)}|${p[2].toFixed(4)}|${pos.x},${pos.y},${pos.z}|${fwd.x},${fwd.y},${fwd.z}` : 'off';
        if (force || key !== this._lastKey) {
            this._lastKey = key;
            this.material.update();
            this.app.renderNextFrame = true;
        }
    }

    // ---- WebGPU: the projector ---------------------------------------------------------------

    _patchProjector() {
        // the projector exists only once a unified scene has drawn; look for it every few frames
        if (++this._seek % 15 !== 1) return;
        const projector = findProjector(this.app.renderer?.gsplatDirector);
        if (!projector || projector.__dof) return;
        const fields = ['_projectorUniformBufferFormat', '_projectorUniformBufferFormatFisheye', '_projectorUniformBufferFormatStereo'];
        const shaped = fields.every((f) => projector[f]?.uniforms)
            && typeof projector._updateMaterial === 'function'
            && typeof projector._destroyProjectorComputes === 'function'
            && typeof pc.UniformBufferFormat === 'function' && typeof pc.UniformFormat === 'function';
        if (!shaped) {
            this._unsupported('the WebGPU projector no longer has the shape this lens patches');
            return;
        }
        try {
            const device = this.app.graphicsDevice;
            const lens = this;
            // 1. the uniform block gains one vec4 at its end, in every variant the projector builds
            for (const f of fields) {
                const old = projector[f].uniforms.map((u) => new pc.UniformFormat(u.name, u.type, u.count || 0));
                projector[f] = new pc.UniformBufferFormat(device, [...old, new pc.UniformFormat('dof_params', pc.UNIFORMTYPE_VEC4)]);
            }
            // 2. ...and so does the WGSL struct that mirrors it, which is written out by hand in the
            //    projector's source rather than generated from that list. The engine builds the GPU
            //    module while it builds the compute, so the struct is extended at that moment: the
            //    WebGPU shader class's module step is wrapped, and touches only code that carries
            //    this lens's own marker (uniforms.dof_params) -- every other shader passes through.
            if (!patchModuleStep(device, () => lens._structMissing())) {
                this._unsupported('the WebGPU shader class has no module step to extend');
                return;
            }
            // 3. the projector takes its hook from the scene material on every material change;
            //    give it the lens's instead, so no other shader ever sees the WGSL above
            const update = projector._updateMaterial;
            projector._updateMaterial = function (material, words) {
                update.call(this, material, words);
                if (lens.state !== 'unsupported' && this._userModifySource !== WGSL) {
                    this._userModifySource = WGSL;
                    this._destroyProjectorComputes();
                }
            };
            projector._userModifySource = WGSL;
            projector._destroyProjectorComputes();
            projector.__dof = true;
            this.state = 'ready';
            this._write(true);
        } catch (err) {
            this._unsupported(err?.message ?? String(err));
        }
    }

    // the struct was not where the module step looked: hand the projector back its stock hook
    _structMissing() {
        if (this.state === 'unsupported') return;
        this._unsupported('the WebGPU projector\'s uniform struct has moved');
        const projector = findProjector(this.app.renderer?.gsplatDirector);
        if (projector) {
            projector._userModifySource = null;
            projector._destroyProjectorComputes();
        }
    }

    _unsupported(why) {
        this.state = 'unsupported';
        console.warn(`Studio viewer: depth of field off (${why}). The room renders sharp.`);
    }
}

const MARKER = 'uniforms.dof_params';
const STRUCT = 'struct ProjectorUniforms {';
let moduleStepPatched = false;

// Wrap WebgpuShader#getComputeShaderModule (reached through a throwaway compute shader, since the
// class is not exported) so that code carrying MARKER gets `dof_params` added to the end of its
// ProjectorUniforms struct -- matching the vec4 appended to the uniform buffer format above.
function patchModuleStep(device, onMissing) {
    if (moduleStepPatched) return true;
    let probe = null;
    try {
        probe = new pc.Shader(device, {
            name: 'dofProbe',
            shaderLanguage: pc.SHADERLANGUAGE_WGSL,
            cshader: '@compute @workgroup_size(1) fn main() {}'
        });
        const proto = Object.getPrototypeOf(probe.impl ?? {});
        const step = proto?.getComputeShaderModule;
        if (typeof step !== 'function') return false;
        proto.getComputeShaderModule = function () {
            const code = this._computeCode;
            if (typeof code === 'string' && code.includes(MARKER) && !code.includes('dof_params: vec4f')) {
                const at = code.indexOf(STRUCT);
                const end = at >= 0 ? code.indexOf('\n}', at) : -1;
                if (end > 0) this._computeCode = `${code.slice(0, end)}\n\tdof_params: vec4f,${code.slice(end)}`;
                else onMissing();
            }
            return step.call(this);
        };
        moduleStepPatched = true;
        return true;
    } catch {
        return false;
    } finally {
        probe?.destroy?.();
    }
}

// director.camerasMap -> per camera .layersMap -> per layer .gsplatManager.renderer.projector, as of
// 2.21 / 2.22. Named first, because that is cheap and says exactly what is assumed; a bounded walk
// of plain properties is the fallback, should a version re-nest it.
function findProjector(director) {
    if (!director) return null;
    for (const cam of director.camerasMap?.values?.() ?? []) {
        for (const layer of cam?.layersMap?.values?.() ?? []) {
            const projector = layer?.gsplatManager?.renderer?.projector;
            if (typeof projector?._createProjectorCompute === 'function') return projector;
        }
    }
    const seen = new Set();
    let level = [director];
    for (let depth = 0; depth < 10 && level.length; depth++) {
        const next = [];
        for (const obj of level) {
            if (!obj || typeof obj !== 'object' || seen.has(obj)) continue;
            seen.add(obj);
            if (typeof obj._createProjectorCompute === 'function') return obj;
            const kids = obj instanceof Map ? [...obj.values()] : Array.isArray(obj) ? obj : Object.values(obj);
            for (const k of kids) {
                if (k && typeof k === 'object' && !ArrayBuffer.isView(k) && !(k instanceof pc.GraphicsDevice)) next.push(k);
            }
        }
        level = next;
    }
    return null;
}
