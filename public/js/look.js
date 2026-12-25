// The darkroom: takes finished frames off the viewer's canvas, averages the lens samples, and grades
// the result onto a second canvas laid over the first.
//
// It is plain WebGL2 reading a canvas, so it does not care which renderer drew the frame and touches
// nothing inside the engine: an engine upgrade cannot break it. recapture.js runs it in the viewer and
// Hero Studio (authoring/hero-studio) runs the same file.
//
// ORDER, and why:
//   develop   frames are averaged as LIGHT (gamma undone), because that is what a sensor adds up.
//             Highlights are lifted first and put back after, c / (1 - k max) and its exact inverse, so
//             a lamp blurred into a disc stays a bright disc, as on film, while anything that did not
//             mix comes back exactly as it went in.
//   glow      what is bright spreads: neutral bloom, plus halation, the red fringe film gets when light
//             bounces off its backing.
//   grade     white balance and exposure in light, contrast in stops about middle grey, then a shoulder.
//   finish    vignette, grain, edge fringing, sharpening.
// With every control at zero the picture that comes out is the picture that went in, to the last bit
// or two, and `bypass` skips even that.

const VERT = `#version 300 es
out vec2 uv;
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); uv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 o;
float peak(vec3 c) { return max(c.r, max(c.g, c.b)); }
vec3 toLight(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toScreen(vec3 c) { c = max(c, 0.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 lift(vec3 c, float k) { return c / max(1.0 - k * min(peak(c), 1.0), 0.02); }
vec3 settle(vec3 c, float k) { return c / (1.0 + k * peak(c)); }
`;
// The mean, with `w` of the held picture still in it. Most frames have none, and then it is not read at all.
const BOTH = `vec3 both(vec2 p) { vec3 c = texture(a, p).rgb; return w > 0.0 ? mix(c, texture(b, p).rgb, w) : c; }
`;

const FRAG = {
    copy: `${HEAD}uniform sampler2D a; void main() { o = vec4(texture(a, vec2(uv.x, 1.0 - uv.y)).rgb, 1.0); }`,
    // running mean: after n frames every one of them weighs 1/n
    gather: `${HEAD}uniform sampler2D frame, sum; uniform float n, k;
        void main() {
            vec3 c = lift(toLight(texture(frame, vec2(uv.x, 1.0 - uv.y)).rgb), k);
            vec3 s = texelFetch(sum, ivec2(gl_FragCoord.xy), 0).rgb;
            o = vec4(n < 1.5 ? c : mix(s, c, 1.0 / n), 1.0);
        }`,
    // a picture developed beforehand (plates.js), `over` of the way over the mean: two frames of a clip, w of the
    // way from the first to the second, and as much of their height as the window shows
    plate: `${HEAD}uniform sampler2D a, b, mean; uniform float w, k, over, tall;
        // A cubic, in nine reads. A clip is hardly ever shown at exactly the size it was taken, and to read
        // between its pixels in a straight line takes a quarter of the fine detail with it. 0.5 is Catmull-Rom; a
        // little more gives back what the coding took as well.
        uniform float C;
        vec3 crisp(sampler2D t, vec2 p) {
            vec2 size = vec2(textureSize(t, 0)), s = p * size, c = floor(s - 0.5) + 0.5, f = s - c;
            vec2 w0 = C * f * (f * (2.0 - f) - 1.0), w1 = 1.0 + f * f * ((2.0 - C) * f + C - 3.0), w2 = f * (C + f * (3.0 - 2.0 * C - (2.0 - C) * f)), w3 = C * f * f * (f - 1.0);
            vec2 wm = w1 + w2, p0 = (c - 1.0) / size, pm = (c + w2 / wm) / size, p3 = (c + 2.0) / size;
            return max(vec3(0.0),
                (textureLod(t, vec2(p0.x, p0.y), 0.0).rgb * w0.x + textureLod(t, vec2(pm.x, p0.y), 0.0).rgb * wm.x + textureLod(t, vec2(p3.x, p0.y), 0.0).rgb * w3.x) * w0.y +
                (textureLod(t, vec2(p0.x, pm.y), 0.0).rgb * w0.x + textureLod(t, vec2(pm.x, pm.y), 0.0).rgb * wm.x + textureLod(t, vec2(p3.x, pm.y), 0.0).rgb * w3.x) * wm.y +
                (textureLod(t, vec2(p0.x, p3.y), 0.0).rgb * w0.x + textureLod(t, vec2(pm.x, p3.y), 0.0).rgb * wm.x + textureLod(t, vec2(p3.x, p3.y), 0.0).rgb * w3.x) * w3.y);
        }
        uniform float small;
        vec3 at(sampler2D t, vec2 p) { return small > 0.0 ? texture(t, p, -0.6).rgb : crisp(t, p); }
        void main() {
            vec2 p = vec2(uv.x, 0.5 - (uv.y - 0.5) * tall);
            vec3 c = lift(toLight(mix(at(a, p), at(b, p), w)), k);
            o = vec4(over < 1.0 ? mix(texelFetch(mean, ivec2(gl_FragCoord.xy), 0).rgb, c, over) : c, 1.0);
        }`,
    // two pictures, w of the way from the first to the second
    blend: `${HEAD}uniform sampler2D a, b; uniform float w; void main() { o = vec4(mix(texture(a, uv).rgb, texture(b, uv).rgb, w), 1.0); }`,
    bright: `${HEAD}uniform sampler2D a, b; uniform float k, knee, w;
        ${BOTH}
        void main() {
            vec2 t = 1.0 / vec2(textureSize(a, 0));
            vec3 s = vec3(0.0); float all = 0.0;
            for (int y = -1; y <= 1; y += 2) for (int x = -1; x <= 1; x += 2) {
                vec3 c = both(uv + vec2(x, y) * t);
                // weighed by 1 / (1 + peak), so one hot splat cannot flicker the whole glow
                float g = 1.0 / (1.0 + peak(c));
                s += c * g; all += g;
            }
            s /= all;
            float p = peak(settle(s, k));
            o = vec4(s * smoothstep(knee, 1.0, p), 1.0);
        }`,
    down: `${HEAD}uniform sampler2D a;
        void main() {
            vec2 t = 1.0 / vec2(textureSize(a, 0));
            vec3 s = texture(a, uv).rgb * 4.0;
            s += texture(a, uv + t * vec2(-1, -1)).rgb + texture(a, uv + t * vec2(1, -1)).rgb + texture(a, uv + t * vec2(-1, 1)).rgb + texture(a, uv + t * vec2(1, 1)).rgb;
            o = vec4(s / 8.0, 1.0);
        }`,
    up: `${HEAD}uniform sampler2D a, b; uniform float spread;
        void main() {
            vec2 t = 1.0 / vec2(textureSize(a, 0));
            vec3 s = vec3(0.0);
            s += (texture(a, uv + t * vec2(-1, 0)).rgb + texture(a, uv + t * vec2(1, 0)).rgb + texture(a, uv + t * vec2(0, -1)).rgb + texture(a, uv + t * vec2(0, 1)).rgb) * 2.0;
            s += texture(a, uv + t * vec2(-1, -1)).rgb + texture(a, uv + t * vec2(1, -1)).rgb + texture(a, uv + t * vec2(-1, 1)).rgb + texture(a, uv + t * vec2(1, 1)).rgb;
            s += texture(a, uv).rgb * 4.0;
            o = vec4(mix(texture(b, uv).rgb, s / 16.0, spread), 1.0);
        }`,
    grade: `${HEAD}uniform sampler2D a, b, glowNear, glowFar;
        uniform float w, k, exposure, contrast, warmth, tint, saturation, fade, shoulder, shadows, split;
        uniform float glow, halation, vignette, grain, fringe, sharpen, seed, aspect;
        uniform vec2 centre;
        ${BOTH}
        vec3 at(vec2 p) { return settle(both(p), k); }
        float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
        void main() {
            vec2 px = 1.0 / vec2(textureSize(a, 0));
            vec2 off = uv - 0.5;
            vec3 c = at(uv);
            if (fringe > 0.0) {
                vec2 f = off * dot(off, off) * 0.030 * fringe;
                c = vec3(at(uv + f).r, c.g, at(uv - f).b);
            }
            if (sharpen > 0.0) {
                vec3 n = (at(uv + vec2(px.x, 0)) + at(uv - vec2(px.x, 0)) + at(uv + vec2(0, px.y)) + at(uv - vec2(0, px.y))) * 0.25;
                // in stops, so a dark edge and a bright one are sharpened alike, and held short of a halo
                vec3 d = clamp(log2((c + 0.004) / (n + 0.004)), -0.6, 0.6);
                c = max(c * exp2(d * sharpen * 0.9), 0.0);
            }
            vec3 near = texture(glowNear, uv).rgb, wide = texture(glowFar, uv).rgb;
            c += near * glow * 0.55 + wide * glow * 0.35;
            c += (near * 0.30 + wide * 0.75) * vec3(1.0, 0.24, 0.07) * halation;

            c *= exp2(exposure) * vec3(1.0 + 0.16 * warmth, 1.0 + 0.02 * warmth - 0.07 * tint, 1.0 - 0.20 * warmth);
            float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
            if (shadows != 0.0) c *= exp2(shadows * 1.4 * exp(-y * 9.0));
            if (contrast != 0.0) c = 0.18 * pow(max(c, 1e-6) / 0.18, vec3(1.0 + 0.45 * contrast));
            y = dot(c, vec3(0.2126, 0.7152, 0.0722));
            c = max(mix(vec3(y), c, 1.0 + saturation), 0.0);
            if (split != 0.0) {
                float hi = smoothstep(0.02, 0.55, y);
                c *= mix(vec3(1.0 - 0.13 * split, 1.0 + 0.01 * split, 1.0 + 0.16 * split), vec3(1.0 + 0.08 * split, 1.0 + 0.01 * split, 1.0 - 0.10 * split), hi);
            }
            if (vignette > 0.0) {
                vec2 v = (uv - mix(vec2(0.5), centre, 0.5)) * vec2(aspect, 1.0) / max(aspect, 1.0);
                c *= mix(1.0, 1.0 / pow(1.0 + dot(v, v) * 2.2, 2.0), vignette);
            }
            if (shoulder > 0.0) {
                // straight up to the shoulder, then easing into white instead of hitting it
                float s0 = mix(1.0, 0.45, shoulder), m = peak(c);
                if (m > s0) c *= (s0 + (1.0 - s0) * (1.0 - exp(-(m - s0) / (1.0 - s0 + 1e-4)))) / m;
            }
            vec3 s = toScreen(c);
            s = s * (1.0 - fade * 0.10) + fade * vec3(0.058, 0.050, 0.046);
            if (grain > 0.0) {
                vec2 q = floor(uv / px);
                float g = hash(q + seed * 61.7) + hash(q * 1.31 + seed * 17.3 + 9.1) - 1.0;
                float l = dot(s, vec3(0.299, 0.587, 0.114));
                s += g * grain * 0.085 * (0.35 + 1.9 * l * (1.0 - l));
            }
            // a hair of dither: a graded dark wall is where 8 bits start to show as bands
            s += (hash(uv / px + 0.5) - 0.5) / 255.0;
            o = vec4(clamp(s, 0.0, 1.0), 1.0);
        }`
};

export const NEUTRAL = Object.freeze({
    exposure: 0, contrast: 0, warmth: 0, tint: 0, saturation: 0, shadows: 0, fade: 0, shoulder: 0, split: 0,
    glow: 0, halation: 0, vignette: 0, grain: 0, fringe: 0, sharpen: 0
});

// Between two looks. A lens and a light are each { on, ...numbers }, where `on` is how much of it there is:
// one that only one of the two has keeps that one's numbers and fades, rather than sweeping through settings
// nobody chose. SHAPE names the numbers with no in-between (a lens has five blades or six).
const SHAPE = ['blades'];
export function mixPart(a, b, k) {
    const p = a?.on ? a : b, q = b?.on ? b : a, out = { on: 0 };
    if (!p) return out;
    for (const key of Object.keys({ ...p, ...q })) {
        const u = p[key], v = q[key];
        out[key] = typeof u === 'number' && typeof v === 'number' && !SHAPE.includes(key) ? u + (v - u) * k : k < 0.5 ? u : v;
    }
    const from = Number(a?.on ?? 0), to = Number(b?.on ?? 0);
    out.on = from + (to - from) * k;
    return out;
}

export function mixGrade(a, b, k) {
    const out = {};
    for (const key of Object.keys(NEUTRAL)) out[key] = (a?.[key] ?? 0) + ((b?.[key] ?? 0) - (a?.[key] ?? 0)) * k;
    return out;
}

const LEVELS = 6;

export class Darkroom {
    n = 0;                       // frames in the mean
    old = 0;                     // how much of the held picture still shows, 0..1

    constructor(canvas) {
        this.canvas = canvas;
        const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
        if (!gl) throw new Error('WebGL2 is not available for the look stage');
        this.float = !!gl.getExtension('EXT_color_buffer_float');
        gl.getExtension('OES_texture_float_linear');
        gl.bindVertexArray(gl.createVertexArray());
        this.prog = Object.fromEntries(Object.entries(FRAG).map(([name, src]) => [name, this._program(name, src)]));
        this.frame = this._texture();
        this.w = this.h = 0;
    }

    _program(name, frag) {
        const gl = this.gl, p = gl.createProgram();
        for (const [t, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]]) {
            const s = gl.createShader(t);
            gl.shaderSource(s, src);
            gl.compileShader(s);
            if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`look shader "${name}": ${gl.getShaderInfoLog(s)}`);
            gl.attachShader(p, s);
        }
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`look shader "${name}": ${gl.getProgramInfoLog(p)}`);
        const at = {};
        for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
            const u = gl.getActiveUniform(p, i);
            at[u.name] = { loc: gl.getUniformLocation(p, u.name), type: u.type };
        }
        return { p, at };
    }

    _texture(filter) {
        const gl = this.gl, t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        const f = filter ?? gl.LINEAR;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return t;
    }

    _target(w, h, wide) {
        const gl = this.gl, tex = this._texture();
        const [int, type] = !this.float ? [gl.RGBA8, gl.UNSIGNED_BYTE] : wide ? [gl.RGBA32F, gl.FLOAT] : [gl.RGBA16F, gl.HALF_FLOAT];
        gl.texImage2D(gl.TEXTURE_2D, 0, int, w, h, 0, gl.RGBA, type, null);
        const fb = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        return { tex, fb, w, h };
    }

    resize(w, h) {
        if (w === this.w && h === this.h) return;
        const gl = this.gl;
        for (const t of [...(this.sum ?? []), ...(this.held ? [this.held] : []), ...(this.chain ?? []), ...(this.back ?? [])]) {
            gl.deleteTexture(t.tex);
            gl.deleteFramebuffer(t.fb);
        }
        this.w = this.canvas.width = w;
        this.h = this.canvas.height = h;
        this.sum = [this._target(w, h, true), this._target(w, h, true)];
        this.held = this._target(w, h, true);
        this.old = 0;
        this.chain = [];
        this.back = [];
        for (let i = 1; i <= LEVELS; i++) {
            const lw = Math.max(2, w >> i), lh = Math.max(2, h >> i);
            this.chain.push(this._target(lw, lh));
            this.back.push(this._target(lw, lh));
        }
        this.n = 0;
    }

    _draw(name, target, uniforms) {
        const gl = this.gl, { p, at } = this.prog[name];
        gl.useProgram(p);
        gl.bindFramebuffer(gl.FRAMEBUFFER, target?.fb ?? null);
        gl.viewport(0, 0, target?.w ?? this.w, target?.h ?? this.h);
        let unit = 0;
        for (const [key, v] of Object.entries(uniforms)) {
            const u = at[key];
            if (!u) continue;
            if (u.type === gl.SAMPLER_2D) {
                gl.activeTexture(gl.TEXTURE0 + unit);
                gl.bindTexture(gl.TEXTURE_2D, v);
                gl.uniform1i(u.loc, unit++);
            } else if (u.type === gl.FLOAT_VEC2) gl.uniform2f(u.loc, v[0], v[1]);
            else gl.uniform1f(u.loc, v);
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // Take the frame the viewer has just drawn. Must run in the same task as the draw: a WebGPU canvas
    // only keeps its picture that long.
    _grab(source) {
        const gl = this.gl;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.frame);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    }

    restart() { this.n = 0; }

    // add one frame to the mean; `highlights` 0..1 is how much brighter than white a lamp may be
    add(source, highlights = 0) {
        this._grab(source);
        this.k = 0.96 * highlights;
        this.n++;
        const [into, from] = this.sum;
        this._draw('gather', into, { frame: this.frame, sum: from.tex, n: this.n, k: this.k });
        this.sum = [from, into];
    }

    // Lay a picture taken beforehand over the mean, or in place of it: { a, b, w } as Plate.at() gives them.
    plate({ a, b, w }, over = 1, highlights = 0) {
        const gl = this.gl;
        this.k = 0.96 * highlights;
        this.slides ??= [{ tex: this._texture() }, { tex: this._texture() }];
        const small = a.codedWidth > this.w * 1.6;
        const slide = (frame, other) => {
            let s = this.slides.find((x) => x.frame === frame);
            if (s) return s;
            s = this.slides.find((x) => x.frame !== other) ?? this.slides[0];
            s.frame = frame;
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, s.tex);
            gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, frame);
            if (small) gl.generateMipmap(gl.TEXTURE_2D);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, small ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
            return s;
        };
        const p = slide(a, b), q = slide(b, a), [into, from] = this.sum;
        this._draw('plate', into, { a: p.tex, b: q.tex, mean: from.tex, w, k: this.k, over, C: 0.75, small: +small, tall: (this.h / this.w) * (a.displayWidth / a.displayHeight) });
        this.sum = [from, into];
        this.n = Math.max(1, this.n);
    }

    // Keep what is showing now, so that whatever is developed next can come up through it: `old` says how much
    // of it is left, and the caller runs that down. Two exposures of one view are never quite the same picture
    // (a few lens samples, or a hundred), and changed from one frame to the next that is a flicker.
    hold() {
        if (!this.n) return;
        const [spare, mean] = this.sum;
        this._draw('blend', spare, { a: mean.tex, b: this.held.tex, w: this.old });
        this.sum = [this.held, mean];
        this.held = spare;
        this.old = 1;
    }

    // the plain frame, untouched
    bypass(source) {
        this._grab(source);
        this._draw('copy', null, { a: this.frame });
    }

    show(look, { centre = [0.5, 0.5], seed = 0 } = {}) {
        const g = { ...NEUTRAL, ...look }, mean = this.sum[1].tex, k = this.k ?? 0, held = { b: this.held.tex, w: this.old };
        let near = this.back[1].tex, far = this.back[LEVELS - 3].tex;
        if (g.glow > 0 || g.halation > 0) {
            this._draw('bright', this.chain[0], { a: mean, ...held, k, knee: 0.35 });
            for (let i = 1; i < LEVELS; i++) this._draw('down', this.chain[i], { a: this.chain[i - 1].tex });
            let below = this.chain[LEVELS - 1].tex;
            for (let i = LEVELS - 2; i >= 0; i--) {
                this._draw('up', this.back[i], { a: below, b: this.chain[i].tex, spread: 0.62 });
                below = this.back[i].tex;
            }
            near = this.back[0].tex;
            far = this.back[LEVELS - 3].tex;
        } else {
            g.glow = g.halation = 0;
        }
        this._draw('grade', null, { a: mean, ...held, glowNear: near, glowFar: far, k, ...g, centre, seed, aspect: this.w / this.h });
    }

    // hand the graphics memory back; the canvas can be thrown away after this
    destroy() {
        this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    }

    // the mean as numbers, for measuring one lens against another
    read() {
        const gl = this.gl, t = this.sum[1], out = new Float32Array(this.w * this.h * 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
        gl.readPixels(0, 0, this.w, this.h, gl.RGBA, gl.FLOAT, out);
        return out;
    }
}
