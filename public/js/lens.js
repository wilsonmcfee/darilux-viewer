// The virtual lens: depth of field, a pool of light about a point, and a cutaway for authoring, all done to
// the splats themselves as they are drawn. recapture.js drives it in the viewer; Hero Studio
// (authoring/hero-studio) drives the same file, so a view is authored through the lens it ships with.
//
// WHAT HAPPENS TO A SPLAT
//   1. APERTURE SAMPLING. A real lens averages the view from every point of its aperture. Seen from
//      one of them, a thing at depth d slides sideways by (u, v) * 2T * (d - F) and a thing in focus
//      does not move. So one frame draws the splats slid for ONE point of the aperture, and averaging
//      a few dozen (look.js does that) IS the lens: true discs instead of soft smudges, a blade shape,
//      and near things that let you see round their edges. Sliding splats rather than moving the camera
//      keeps the sort order, re-bakes no colour, and lets the sharp zone hold exactly.
//   2. THE REST AS SOFTNESS. With n samples the gaps between them are filled by widening each splat,
//      scaled by 1 / sqrt(n): one sample is a soft but complete lens, a hundred is a photograph.
//      Adding blur^2 to every axis's variance is isotropic, so it survives any rotation. A widened splat
//      is thinned by the growth of the area it is DRAWN with, never less than a third of a pixel wide.
//      The first version of this lens used the splat's own size, and a scan is full of needles with no
//      width at all: there the slightest blur makes them vanish, and dark blotches open up in ceilings and
//      under desks. (Thinning by optical depth, 1 - (1 - a)^r, was tried too, and measured worse against a
//      256-sample lens on all four views. See authoring/hero-studio/measure.js.)
//   3. A POOL OF LIGHT. The pivot is a place in the room, so light can be too: splats fall off with
//      their real distance from the line, not with their distance from the middle of the picture.
//   4. CUTAWAY, for authoring: hides what is nearer than a depth, to see a line inside a thing.
//
// Depth here is distance ALONG THE CAMERA'S AXIS. `focus` must be too: the straight-line distance to
// something off to one side is longer, by 13% for a subject at the tour's place in the frame.
//
// HOW IT GETS IN. The engine exposes one per-splat hook, the `gsplatModifyVS` chunk, and both of its
// renderers for a unified scene call it at draw time:
//   - WebGL2 (CPU sort): a vertex shader that takes chunks and uniforms from app.scene.gsplat.material.
//     Public API, nothing patched.
//   - WebGPU (GPU sort): a compute "projector" whose uniform block is a FIXED list, so a page cannot hand
//     it a focus distance. This module adds its vec4s to that list on the live projector, and to the WGSL
//     struct that mirrors it, and gives the projector the hook directly, so no other shader sees it. That
//     is the only reach past the public API. It is feature-checked: if the engine's shape has moved it warns
//     once and the room renders sharp. The lens is lost, never the room. Re-check on every PlayCanvas bump:
//     grep the engine for `_projectorUniformBufferFormat`, `_updateMaterial` and `_destroyProjectorComputes`.

import * as pc from 'playcanvas';

const FIELDS = ['dof_params', 'dof_shift', 'dof_aux', 'dof_light', 'dof_pool'];
// dof_params  T, focus, band, on
// dof_shift   aperture point x, y (unit disc, times 2T), anti-alias x, y (world units per unit depth)
// dof_aux     softness (0..1 of the widening), least drawn width per unit depth, cutaway depth, light on
// dof_light   pivot x, y, z, pool radius
// dof_pool    room level, softness, gain on the subject, warmth

const GLSL = /* glsl */ `
uniform vec4 dof_params;
uniform vec4 dof_shift;
uniform vec4 dof_aux;
uniform vec4 dof_light;
uniform vec4 dof_pool;
uniform vec3 dof_camPos;
uniform vec3 dof_camDir;
uniform vec3 dof_camRight;
uniform vec3 dof_camUp;
float dofRatio = 1.0;
float dofCut = 1.0;
void modifySplatCenter(inout vec3 center) {
    float d = dot(center - dof_camPos, dof_camDir);
    dofCut = (dof_aux.z > 0.0 && d < dof_aux.z) ? 0.0 : 1.0;
    vec2 s = dof_shift.zw * d;
    if (dof_params.w > 0.5) {
        float off = d - dof_params.y;
        s += dof_shift.xy * sign(off) * max(0.0, abs(off) - dof_params.z * d);
    }
    center += dof_camRight * s.x + dof_camUp * s.y;
}
void modifySplatRotationScale(vec3 originalCenter, vec3 modifiedCenter, inout vec4 rotation, inout vec3 scale) {
    dofRatio = 1.0;
    if (dof_params.w < 0.5) return;
    float d = max(dot(modifiedCenter - dof_camPos, dof_camDir), 1e-4);
    float b = dof_params.x * dof_aux.x * max(0.0, abs(d - dof_params.y) - dof_params.z * d);
    if (b <= 0.0) return;
    vec3 n2 = scale * scale + b * b;
    float px = dof_aux.y * d;
    vec3 s2 = max(scale * scale, vec3(px * px));
    vec3 w2 = s2 + b * b;
    float a0 = s2.x * s2.y * s2.z / max(min(s2.x, min(s2.y, s2.z)), 1e-20);
    float a1 = w2.x * w2.y * w2.z / max(min(w2.x, min(w2.y, w2.z)), 1e-20);
    dofRatio = sqrt(a0 / max(a1, 1e-20));
    scale = sqrt(n2);
}
void modifySplatColor(vec3 center, inout vec4 color) {
    color.a *= dofRatio * dofCut;
    if (dof_aux.w > 0.0) {
        vec3 v = center - dof_light.xyz;
        float r = length(vec3(v.x, v.y * 0.6, v.z));
        float far = smoothstep(dof_light.w, dof_light.w * (1.0 + 3.0 * dof_pool.y) + 1e-4, r);
        float level = mix(dof_pool.z, dof_pool.x, far);
        vec3 tint = mix(vec3(1.0 + 0.10 * dof_pool.w, 1.0, 1.0 - 0.16 * dof_pool.w), vec3(1.0 - 0.06 * dof_pool.w, 1.0, 1.0 + 0.08 * dof_pool.w), far);
        color.rgb *= mix(vec3(1.0), tint * level, dof_aux.w);
    }
}
`;

const WGSL = /* wgsl */ `
var<private> dofRatio: f32 = 1.0;
var<private> dofCut: f32 = 1.0;
fn modifySplatCenter(center: ptr<function, vec3f>) {
    // cameraDirection points BACK along the camera's axis (its +Z), so depth is the negative
    let d = -dot(*center - uniforms.cameraPosition, uniforms.cameraDirection);
    dofCut = select(1.0, 0.0, uniforms.dof_aux.z > 0.0 && d < uniforms.dof_aux.z);
    var s = uniforms.dof_shift.zw * d;
    if (uniforms.dof_params.w > 0.5) {
        let off = d - uniforms.dof_params.y;
        s += uniforms.dof_shift.xy * sign(off) * max(0.0, abs(off) - uniforms.dof_params.z * d);
    }
    let right = vec3f(uniforms.viewMatrix[0].x, uniforms.viewMatrix[1].x, uniforms.viewMatrix[2].x);
    let up = vec3f(uniforms.viewMatrix[0].y, uniforms.viewMatrix[1].y, uniforms.viewMatrix[2].y);
    *center = *center + right * s.x + up * s.y;
}
fn modifySplatRotationScale(originalCenter: vec3f, modifiedCenter: vec3f, rotation: ptr<function, vec4f>, scale: ptr<function, vec3f>) {
    dofRatio = 1.0;
    let p = uniforms.dof_params;
    if (p.w < 0.5) { return; }
    let d = max(-dot(modifiedCenter - uniforms.cameraPosition, uniforms.cameraDirection), 1e-4);
    let b = p.x * uniforms.dof_aux.x * max(0.0, abs(d - p.y) - p.z * d);
    if (b <= 0.0) { return; }
    let n2 = (*scale) * (*scale) + vec3f(b * b);
    let px = uniforms.dof_aux.y * d;
    let s2 = max((*scale) * (*scale), vec3f(px * px));
    let w2 = s2 + vec3f(b * b);
    let a0 = s2.x * s2.y * s2.z / max(min(s2.x, min(s2.y, s2.z)), 1e-20);
    let a1 = w2.x * w2.y * w2.z / max(min(w2.x, min(w2.y, w2.z)), 1e-20);
    dofRatio = sqrt(a0 / max(a1, 1e-20));
    *scale = sqrt(n2);
}
fn modifySplatColor(center: vec3f, color: ptr<function, vec4f>) {
    var c = *color;
    c.a = c.a * dofRatio * dofCut;
    let on = uniforms.dof_aux.w;
    if (on > 0.0) {
        let v = center - uniforms.dof_light.xyz;
        let r = length(vec3f(v.x, v.y * 0.6, v.z));
        let w = uniforms.dof_pool.w;
        let far = smoothstep(uniforms.dof_light.w, uniforms.dof_light.w * (1.0 + 3.0 * uniforms.dof_pool.y) + 1e-4, r);
        let level = mix(uniforms.dof_pool.z, uniforms.dof_pool.x, far);
        let tint = mix(vec3f(1.0 + 0.10 * w, 1.0, 1.0 - 0.16 * w), vec3f(1.0 - 0.06 * w, 1.0, 1.0 + 0.08 * w), far);
        c = vec4f(c.rgb * mix(vec3f(1.0), tint * level, on), c.a);
    }
    *color = c;
}
`;

const SENSOR_H_MM = 24;

// The focal length a vertical field of view amounts to on full frame.
export const mmFromVfov = (vfovDeg) => (SENSOR_H_MM / 2) / Math.tan((vfovDeg * Math.PI) / 360);

// T = tan(aperture angle / 2) = D / 4F, with D and F in metres. sigma = T |d - F| is the standard
// deviation of the blur disc at depth d; the disc's radius is twice that.
export function apertureTan({ fNumber, isolation, lensMm, focus, unitsPerMetre }) {
    const focusM = Math.max(0.2, focus / (unitsPerMetre || 1));
    return ((lensMm * isolation) / fNumber / 1000) / (4 * focusM);
}

export class Lens {
    state = 'pending';           // 'ready' | 'pending' | 'unsupported'
    params = new Float32Array(4);
    shift = new Float32Array(4);
    aux = new Float32Array([1, 0, 0, 0]);
    light = new Float32Array(4);
    pool = new Float32Array([1, 0.5, 1, 0]);
    _cam = { pos: new Float32Array(3), dir: new Float32Array(3), right: new Float32Array(3), up: new Float32Array(3) };

    constructor(app, camera) {
        this.app = app;
        this.camera = camera;
        this.webgpu = app.graphicsDevice.isWebGPU;
        const material = app.scene.gsplat?.material;
        if (!material?.getShaderChunks || !material.setParameter) {
            this._unsupported('app.scene.gsplat.material has no shader chunks');
            return;
        }
        this.material = material;
        if (!this.webgpu) {
            material.getShaderChunks(pc.SHADERLANGUAGE_GLSL).set('gsplatModifyVS', GLSL);
            this.state = 'ready';
        }
        this.write();
    }

    // Call before every draw: the uniforms are read as the frame is built.
    write() {
        if (!this.material) return;
        if (this.webgpu && this.state === 'pending') this._patchProjector();
        const m = this.camera.getWorldTransform(), c = this._cam, p = this.camera.getPosition();
        const x = m.getX(new pc.Vec3()).normalize(), y = m.getY(new pc.Vec3()).normalize(), z = m.getZ(new pc.Vec3()).normalize();
        c.pos.set([p.x, p.y, p.z]);
        c.right.set([x.x, x.y, x.z]);
        c.up.set([y.x, y.y, y.z]);
        c.dir.set([-z.x, -z.y, -z.z]);
        const set = (n, v) => this.material.setParameter(n, v);
        set('dof_params', this.params);
        set('dof_shift', this.shift);
        set('dof_aux', this.aux);
        set('dof_light', this.light);
        set('dof_pool', this.pool);
        if (!this.webgpu) {
            set('dof_camPos', c.pos);
            set('dof_camDir', c.dir);
            set('dof_camRight', c.right);
            set('dof_camUp', c.up);
        }
        this.material.update();
    }

    // ---- WebGPU: extend the projector ------------------------------------------------------------------

    _patchProjector() {
        const projector = findProjector(this.app.renderer?.gsplatDirector);
        if (!projector || projector.__lens2) return;
        const formats = ['_projectorUniformBufferFormat', '_projectorUniformBufferFormatFisheye', '_projectorUniformBufferFormatStereo'];
        const shaped = formats.every((f) => projector[f]?.uniforms)
            && typeof projector._updateMaterial === 'function' && typeof projector._destroyProjectorComputes === 'function'
            && typeof pc.UniformBufferFormat === 'function' && typeof pc.UniformFormat === 'function';
        if (!shaped) return this._unsupported('the WebGPU projector no longer has the shape this lens patches');
        try {
            const device = this.app.graphicsDevice;
            for (const f of formats) {
                const old = projector[f].uniforms.map((u) => new pc.UniformFormat(u.name, u.type, u.count || 0));
                projector[f] = new pc.UniformBufferFormat(device, [...old, ...FIELDS.map((n) => new pc.UniformFormat(n, pc.UNIFORMTYPE_VEC4))]);
            }
            if (!patchModuleStep(device, () => this._unsupported('the projector\'s uniform struct has moved'))) {
                return this._unsupported('the WebGPU shader class has no module step to extend');
            }
            const update = projector._updateMaterial, lens = this;
            projector._updateMaterial = function (material, words) {
                update.call(this, material, words);
                if (lens.state !== 'unsupported' && this._userModifySource !== WGSL) {
                    this._userModifySource = WGSL;
                    this._destroyProjectorComputes();
                }
            };
            projector._userModifySource = WGSL;
            projector._destroyProjectorComputes();
            projector.__lens2 = true;
            this.state = 'ready';
        } catch (err) {
            this._unsupported(err?.message ?? String(err));
        }
    }

    // a new scan can bring a new projector; look again
    rescan() {
        if (this.webgpu && this.state === 'ready') {
            const projector = findProjector(this.app.renderer?.gsplatDirector);
            if (!projector?.__lens2) this.state = 'pending';
        }
    }

    _unsupported(why) {
        this.state = 'unsupported';
        console.warn(`Virtual lens off (${why}). The room renders sharp.`);
        const projector = this.webgpu && findProjector(this.app.renderer?.gsplatDirector);
        if (projector) {
            projector._userModifySource = null;
            projector._destroyProjectorComputes?.();
        }
    }
}

const MARKER = 'uniforms.dof_params';
const STRUCT = 'struct ProjectorUniforms {';
let moduleStepPatched = false;

function patchModuleStep(device, onMissing) {
    if (moduleStepPatched) return true;
    let probe = null;
    try {
        probe = new pc.Shader(device, { name: 'lensProbe', shaderLanguage: pc.SHADERLANGUAGE_WGSL, cshader: '@compute @workgroup_size(1) fn main() {}' });
        const proto = Object.getPrototypeOf(probe.impl ?? {});
        const step = proto?.getComputeShaderModule;
        if (typeof step !== 'function') return false;
        proto.getComputeShaderModule = function () {
            const code = this._computeCode;
            if (typeof code === 'string' && code.includes(MARKER) && !code.includes('dof_params: vec4f')) {
                const at = code.indexOf(STRUCT);
                const end = at >= 0 ? code.indexOf('\n}', at) : -1;
                if (end > 0) this._computeCode = `${code.slice(0, end)}${FIELDS.map((n) => `\n\t${n}: vec4f,`).join('')}${code.slice(end)}`;
                else onMissing();
            }
            return step.call(this);
        };
        return (moduleStepPatched = true);
    } catch {
        return false;
    } finally {
        probe?.destroy?.();
    }
}

function findProjector(director) {
    for (const cam of director?.camerasMap?.values?.() ?? []) {
        for (const layer of cam?.layersMap?.values?.() ?? []) {
            const projector = layer?.gsplatManager?.renderer?.projector;
            if (typeof projector?._createProjectorCompute === 'function') return projector;
        }
    }
    return null;
}

// ---- where on the aperture to look from -------------------------------------------------------------
// n points spread evenly over the opening (a sunflower spiral), squeezed into a polygon when the lens has
// blades. Shuffled in golden-ratio order, so stopping early still covers the whole opening.
export function aperturePoints(n, { blades = 0, squeeze = 1, turn = 0 } = {}) {
    if (n <= 1) return [[0, 0]];
    const out = [];
    for (let i = 0; i < n; i++) {
        let r = Math.sqrt((i + 0.5) / n);
        const a = i * 2.39996322972865332 + turn;
        if (blades >= 3) {
            const seg = (2 * Math.PI) / blades;
            const local = (((a % seg) + seg) % seg) - seg / 2;
            // the polygon with the same area as the unit disc, so blades change the shape and not the blur
            const inr = Math.sqrt(Math.PI / (blades * Math.tan(Math.PI / blades)));
            r *= inr / Math.cos(local);
        }
        out.push([r * Math.cos(a) * Math.sqrt(squeeze), r * Math.sin(a) / Math.sqrt(squeeze)]);
    }
    const order = out.map((p, i) => [(i * 0.6180339887498949) % 1, p]).sort((a, b) => a[0] - b[0]).map((e) => e[1]);
    // centred, so the average view is the view: a lopsided handful would shift the picture as it develops
    const mx = order.reduce((s, p) => s + p[0], 0) / n, my = order.reduce((s, p) => s + p[1], 0) / n;
    return order.map(([x, y]) => [x - mx, y - my]);
}
