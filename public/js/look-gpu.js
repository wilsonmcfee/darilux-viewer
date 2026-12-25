// The darkroom of look.js, for phones: the same pictures, developed on the graphics device that drew them.
//
// look.js reads the viewer's canvas from a second graphics context, so that it works with either renderer and
// needs nothing from the engine. A desktop hands a canvas over on the graphics card. Safari does not: it
// brings each frame back into main memory and sends it out again (WebGLRenderingContextBase::texImageImpl),
// so the phone waits for the scan to be drawn, copies it twice, and only then starts on the look. Here the
// frame never leaves the device: it is copied from one texture to another in the same queue.
//
// The passes, their order and their numbers are look.js's; what each is for is written there. A change to one
// belongs in both. Three things differ, none of which shows:
//   - textures here start at the top, so nothing is turned over on the way in;
//   - the mean is kept in half floats, which every phone can filter. Full floats need a graphics chip that
//     says it can, and on one that cannot the look would come out black;
//   - a picture is drawn again to be read (see again()): a WebGPU canvas keeps it for one task only.
// And look.js's plate() has no twin here: the clips of plates.js are of the desktop's framing.
//
// The only thing taken from the engine is its device and canvas context: `wgpu` and `gpuContext`.

import { NEUTRAL } from './look.js';

const WGSL = /* wgsl */ `
struct Draw {
    n: f32, k: f32, w: f32, knee: f32,
    spread: f32, exposure: f32, contrast: f32, warmth: f32,
    tint: f32, saturation: f32, fade: f32, shoulder: f32,
    shadows: f32, split: f32, glow: f32, halation: f32,
    vignette: f32, grain: f32, fringe: f32, sharpen: f32,
    seed: f32, aspect: f32, centre: vec2f,
}
@group(0) @binding(0) var<uniform> u: Draw;
@group(0) @binding(1) var smooth_: sampler;
@group(0) @binding(2) var a: texture_2d<f32>;
@group(0) @binding(3) var b: texture_2d<f32>;
@group(0) @binding(4) var c: texture_2d<f32>;
@group(0) @binding(5) var d: texture_2d<f32>;

struct Seen { @builtin(position) at: vec4f, @location(0) uv: vec2f }
@vertex fn whole(@builtin(vertex_index) i: u32) -> Seen {
    let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
    return Seen(vec4f(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0), p);
}

fn peak(x: vec3f) -> f32 { return max(x.r, max(x.g, x.b)); }
fn toLight(x: vec3f) -> vec3f { return select(pow((x + 0.055) / 1.055, vec3f(2.4)), x / 12.92, x < vec3f(0.04045)); }
fn toScreen(y: vec3f) -> vec3f { let x = max(y, vec3f(0.0)); return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, x * 12.92, x < vec3f(0.0031308)); }
fn lift(x: vec3f, k: f32) -> vec3f { return x / max(1.0 - k * min(peak(x), 1.0), 0.02); }
fn settle(x: vec3f, k: f32) -> vec3f { return x / (1.0 + k * peak(x)); }
fn tap(t: texture_2d<f32>, p: vec2f) -> vec3f { return textureSampleLevel(t, smooth_, p, 0.0).rgb; }
// the mean, with \`w\` of the held picture still in it; most frames have none, and then it is not read at all
fn both(p: vec2f) -> vec3f { let x = tap(a, p); if (u.w > 0.0) { return mix(x, tap(b, p), u.w); } return x; }

@fragment fn gather(s: Seen) -> @location(0) vec4f {
    let at = vec2i(s.at.xy); let x = lift(toLight(textureLoad(a, at, 0).rgb), u.k);
    if (u.n < 1.5) { return vec4f(x, 1.0); }
    return vec4f(mix(textureLoad(b, at, 0).rgb, x, 1.0 / u.n), 1.0);
}
@fragment fn blend(s: Seen) -> @location(0) vec4f { return vec4f(both(s.uv), 1.0); }
@fragment fn bright(s: Seen) -> @location(0) vec4f {
    let t = 1.0 / vec2f(textureDimensions(a));
    var sum = vec3f(0.0); var all = 0.0;
    for (var i = 0; i < 4; i++) {
        let x = both(s.uv + vec2f(f32(i & 1) * 2.0 - 1.0, f32(i >> 1) * 2.0 - 1.0) * t); let g = 1.0 / (1.0 + peak(x));
        sum += x * g; all += g;
    }
    sum /= all;
    return vec4f(sum * smoothstep(u.knee, 1.0, peak(settle(sum, u.k))), 1.0);
}
@fragment fn down(s: Seen) -> @location(0) vec4f {
    let t = 1.0 / vec2f(textureDimensions(a)); let p = s.uv;
    return vec4f((tap(a, p) * 4.0 + tap(a, p + t * vec2f(-1, -1)) + tap(a, p + t * vec2f(1, -1)) + tap(a, p + t * vec2f(-1, 1)) + tap(a, p + t * vec2f(1, 1))) / 8.0, 1.0);
}
@fragment fn up(s: Seen) -> @location(0) vec4f {
    let t = 1.0 / vec2f(textureDimensions(a)); let p = s.uv;
    var x = (tap(a, p + t * vec2f(-1, 0)) + tap(a, p + t * vec2f(1, 0)) + tap(a, p + t * vec2f(0, -1)) + tap(a, p + t * vec2f(0, 1))) * 2.0;
    x += tap(a, p + t * vec2f(-1, -1)) + tap(a, p + t * vec2f(1, -1)) + tap(a, p + t * vec2f(-1, 1)) + tap(a, p + t * vec2f(1, 1));
    x += tap(a, p) * 4.0;
    return vec4f(mix(tap(b, p), x / 16.0, u.spread), 1.0);
}

fn at(p: vec2f) -> vec3f { return settle(both(p), u.k); }
fn hash(p: vec2f) -> f32 { var q = fract(p.xyx * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
@fragment fn grade(s: Seen) -> @location(0) vec4f {
    let uv = s.uv; let size = vec2f(textureDimensions(a)); let px = 1.0 / size; let off = uv - 0.5;
    var x = at(uv);
    if (u.fringe > 0.0) {
        let f = off * dot(off, off) * 0.030 * u.fringe;
        x = vec3f(at(uv + f).r, x.g, at(uv - f).b);
    }
    if (u.sharpen > 0.0) {
        let n = (at(uv + vec2f(px.x, 0)) + at(uv - vec2f(px.x, 0)) + at(uv + vec2f(0, px.y)) + at(uv - vec2f(0, px.y))) * 0.25;
        let e = clamp(log2((x + 0.004) / (n + 0.004)), vec3f(-0.6), vec3f(0.6));
        x = max(x * exp2(e * u.sharpen * 0.9), vec3f(0.0));
    }
    if (u.glow > 0.0 || u.halation > 0.0) {
        let near = tap(c, uv); let wide = tap(d, uv);
        x += near * u.glow * 0.55 + wide * u.glow * 0.35;
        x += (near * 0.30 + wide * 0.75) * vec3f(1.0, 0.24, 0.07) * u.halation;
    }
    x *= exp2(u.exposure) * vec3f(1.0 + 0.16 * u.warmth, 1.0 + 0.02 * u.warmth - 0.07 * u.tint, 1.0 - 0.20 * u.warmth);
    var y = dot(x, vec3f(0.2126, 0.7152, 0.0722));
    if (u.shadows != 0.0) { x *= exp2(u.shadows * 1.4 * exp(-y * 9.0)); }
    if (u.contrast != 0.0) { x = 0.18 * pow(max(x, vec3f(1e-6)) / 0.18, vec3f(1.0 + 0.45 * u.contrast)); }
    y = dot(x, vec3f(0.2126, 0.7152, 0.0722));
    x = max(mix(vec3f(y), x, 1.0 + u.saturation), vec3f(0.0));
    if (u.split != 0.0) {
        x *= mix(vec3f(1.0 - 0.13 * u.split, 1.0 + 0.01 * u.split, 1.0 + 0.16 * u.split), vec3f(1.0 + 0.08 * u.split, 1.0 + 0.01 * u.split, 1.0 - 0.10 * u.split), smoothstep(0.02, 0.55, y));
    }
    if (u.vignette > 0.0) {
        let v = (uv - mix(vec2f(0.5), u.centre, 0.5)) * vec2f(u.aspect, 1.0) / max(u.aspect, 1.0);
        x *= mix(1.0, 1.0 / pow(1.0 + dot(v, v) * 2.2, 2.0), u.vignette);
    }
    if (u.shoulder > 0.0) {
        let s0 = mix(1.0, 0.45, u.shoulder); let m = peak(x);
        if (m > s0) { x *= (s0 + (1.0 - s0) * (1.0 - exp(-(m - s0) / (1.0 - s0 + 1e-4)))) / m; }
    }
    var o = toScreen(x);
    o = o * (1.0 - u.fade * 0.10) + u.fade * vec3f(0.058, 0.050, 0.046);
    let q = vec2f(s.at.x - 0.5, size.y - s.at.y - 0.5);       // counted from the bottom, so the grain is look.js's grain
    if (u.grain > 0.0) {
        let g = hash(q + u.seed * 61.7) + hash(q * 1.31 + u.seed * 17.3 + 9.1) - 1.0; let l = dot(o, vec3f(0.299, 0.587, 0.114));
        o += g * u.grain * 0.085 * (0.35 + 1.9 * l * (1.0 - l));
    }
    o += (hash(q + 1.0) - 0.5) / 255.0;
    return vec4f(clamp(o, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

const FIELDS = ['n', 'k', 'w', 'knee', 'spread', 'exposure', 'contrast', 'warmth', 'tint', 'saturation', 'fade', 'shoulder', 'shadows', 'split',
    'glow', 'halation', 'vignette', 'grain', 'fringe', 'sharpen', 'seed', 'aspect'];
const PLACE = Object.fromEntries(FIELDS.map((name, i) => [name, i]));
const CENTRE = FIELDS.length;               // a vec2 after them, on an even place as WGSL wants it
const LEVELS = 6;
const SLOT = 256, SLOTS = 32;               // bytes of numbers a draw has, and how many draws one submission can hold
const HALF = 'rgba16float';

export class DeviceDarkroom {
    n = 0;                                  // frames in the mean
    old = 0;                                // how much of the held picture still shows, 0..1
    w = 0;
    h = 0;
    _numbers = new Float32Array((SLOT * SLOTS) / 4);
    _slot = 0;
    _groups = new Map();
    _ids = 0;

    // `engine` is the engine's own graphics device, a WebGPU one
    constructor(canvas, engine) {
        const device = this.device = engine.wgpu;
        this.canvas = canvas;
        this.source = engine.gpuContext;
        this.context = canvas.getContext('webgpu');
        if (!device || !this.source || !this.context) throw new Error('no WebGPU canvas for the look stage');
        const format = navigator.gpu.getPreferredCanvasFormat();
        this.context.configure({ device, format, alphaMode: 'opaque' });
        device.pushErrorScope('validation');
        const module = device.createShaderModule({ label: 'look', code: WGSL });
        const stage = GPUShaderStage.FRAGMENT, texture = { sampleType: 'float' };
        this.layout = device.createBindGroupLayout({
            entries: [
                { binding: 0, visibility: stage, buffer: { hasDynamicOffset: true, minBindingSize: 96 } },
                { binding: 1, visibility: stage, sampler: {} },
                ...[2, 3, 4, 5].map((binding) => ({ binding, visibility: stage, texture }))
            ]
        });
        const layout = device.createPipelineLayout({ bindGroupLayouts: [this.layout] });
        const make = (entryPoint, target = HALF) => device.createRenderPipeline({
            label: `look ${entryPoint}`, layout, vertex: { module, entryPoint: 'whole' }, fragment: { module, entryPoint, targets: [{ format: target }] }
        });
        this.pipes = { gather: make('gather'), blend: make('blend'), bright: make('bright'), down: make('down'), up: make('up'), grade: make('grade', format) };
        this.trouble = device.popErrorScope();      // a shader the device will not take says so later, not by throwing
        this.uniforms = device.createBuffer({ size: SLOT * SLOTS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
        this.blank = this._texture(1, 1, HALF);
    }

    _texture(w, h, format, usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT) {
        const texture = this.device.createTexture({ size: [w, h], format, usage });
        return { texture, view: texture.createView(), id: this._ids++ };
    }

    _clear() {
        for (const t of [this.frame, this.held, ...(this.sum ?? []), ...(this.chain ?? []), ...(this.back ?? [])]) t?.texture.destroy();
        this._groups.clear();
    }

    resize(w, h) {
        if (w === this.w && h === this.h) return;
        this._clear();
        this.w = this.canvas.width = w;
        this.h = this.canvas.height = h;
        this.frame = this._texture(w, h, this.source.getCurrentTexture().format, GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST);
        this.sum = [this._texture(w, h, HALF), this._texture(w, h, HALF)];
        this.held = this._texture(w, h, HALF);
        this.chain = [];
        this.back = [];
        for (let i = 1; i <= LEVELS; i++) {
            const lw = Math.max(2, w >> i), lh = Math.max(2, h >> i);
            this.chain.push(this._texture(lw, lh, HALF));
            this.back.push(this._texture(lw, lh, HALF));
        }
        this.n = this.old = 0;
    }

    _group(textures) {
        const key = textures.map((t) => t.id).join();
        let group = this._groups.get(key);
        if (!group) {
            group = this.device.createBindGroup({
                layout: this.layout,
                entries: [
                    { binding: 0, resource: { buffer: this.uniforms, size: SLOT } }, { binding: 1, resource: this.sampler },
                    ...textures.map((t, i) => ({ binding: 2 + i, resource: t.view }))
                ]
            });
            this._groups.set(key, group);
        }
        return group;
    }

    _begin() {
        this._slot = 0;
        this._encoder = this.device.createCommandEncoder();
    }

    _pass(name, view, [a = this.blank, b = this.blank, c = this.blank, d = this.blank], numbers) {
        const at = (this._slot * SLOT) / 4;
        for (const key in numbers) if (key in PLACE) this._numbers[at + PLACE[key]] = numbers[key];
        if (numbers.centre) this._numbers.set(numbers.centre, at + CENTRE);
        const pass = this._encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
        pass.setPipeline(this.pipes[name]);
        pass.setBindGroup(0, this._group([a, b, c, d]), [this._slot++ * SLOT]);
        pass.draw(3);
        pass.end();
    }

    _end() {
        this.device.queue.writeBuffer(this.uniforms, 0, this._numbers, 0, (this._slot * SLOT) / 4);
        this.device.queue.submit([this._encoder.finish()]);
        this._encoder = null;
    }

    restart() { this.n = 0; }

    // Add the frame the engine has just drawn to the mean. In the same task as the draw, as in look.js.
    add(_, highlights = 0) {
        this.k = 0.96 * highlights;
        this.n++;
        const [into, from] = this.sum;
        this._begin();
        this._encoder.copyTextureToTexture({ texture: this.source.getCurrentTexture() }, { texture: this.frame.texture }, [this.w, this.h]);
        this._pass('gather', into.view, this.n > 1 ? [this.frame, from] : [this.frame], { n: this.n, k: this.k });
        this._end();
        this.sum = [from, into];
    }

    hold() {
        if (!this.n) return;
        const [spare, mean] = this.sum;
        this._begin();
        this._pass('blend', spare.view, [mean, this.held], { w: this.old });
        this._end();
        this.sum = [this.held, mean];
        this.held = spare;
        this.old = 1;
    }

    show(look, { centre = [0.5, 0.5], seed = 0 } = {}) {
        this._last = [look, { centre, seed }];
        const g = { ...NEUTRAL, ...look }, mean = this.sum[1], k = this.k ?? 0, w = this.old, lit = g.glow > 0 || g.halation > 0;
        this._begin();
        if (lit) {
            this._pass('bright', this.chain[0].view, [mean, this.held], { k, w, knee: 0.35 });
            for (let i = 1; i < LEVELS; i++) this._pass('down', this.chain[i].view, [this.chain[i - 1]], {});
            let below = this.chain[LEVELS - 1];
            for (let i = LEVELS - 2; i >= 0; i--) {
                this._pass('up', this.back[i].view, [below, this.chain[i]], { spread: 0.62 });
                below = this.back[i];
            }
        } else g.glow = g.halation = 0;
        this._pass('grade', this.context.getCurrentTexture().createView(), [mean, this.held, ...(lit ? [this.back[0], this.back[LEVELS - 3]] : [])],
            { ...g, k, w, seed, aspect: this.w / this.h, centre: [centre[0], 1 - centre[1]] });
        this._end();
    }

    // the last picture once more, for whoever is about to read the canvas in this same task
    again() {
        if (this._last && this.n) this.show(...this._last);
    }

    // when everything asked for so far has been drawn
    finished() { return this.device.queue.onSubmittedWorkDone(); }

    destroy() {
        this._clear();
        this.blank.texture.destroy();
        this.uniforms.destroy();
        this.context.unconfigure();
    }
}
