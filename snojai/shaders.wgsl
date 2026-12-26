// Snojai/Render/Splat.metal, rewritten line for line in WebGPU's shading language.
// Change one and the other should follow. The comments that explain the look are over there.
// Only the start of splatVertex differs: here, many objects are drawn at once.

struct Splat {
    px: f32, py: f32, pz: f32,
    radius: f32,
    normal: u32,
    albedo: u32,
    light: u32,
    misc: u32,
}

const KIND_SNOW = 1u;
const KIND_PLUSH = 2u;
const KIND_GLOW = 3u;
const KIND_FLAKE = 4u;
const KIND_SHINY = 5u;
const KIND_POOL = 10u;
const KIND_STREAM = 11u;
const KIND_GROUND = 6u;
const KIND_FUR = 7u;
const KIND_ICE = 8u;
const KIND_MIRROR = 9u;

struct Frame {
    viewProj: mat4x4f,
    camPos: vec4f,
    camRight: vec4f,
    camUp: vec4f,
    camForward: vec4f,
    sunDir: vec4f,
    mouth: vec4f,
    haze: vec4f,
    focus: vec4f,
    beam: vec4f,
    beamDir: vec4f,
    occluders: array<vec4f, 16>,
}
struct Object {
    model: mat4x4f,
    lamp: vec4f,
    params: vec4f,
    logo: vec4f,
    first: u32, // its splats
    count: u32,
}

@group(0) @binding(0) var<uniform> F: Frame;
@group(1) @binding(0) var<storage, read> splats: array<Splat>;
@group(2) @binding(0) var<storage, read> objects: array<Object>;
@group(2) @binding(1) var<storage, read> chunks: array<vec2u>; // which object, and how many of its splats come before

// ---------------------------------------------------------------- helpers

fn hashU(v: u32) -> u32 {
    var x = v;
    x ^= x >> 16u; x *= 0x7feb352du;
    x ^= x >> 15u; x *= 0x846ca68bu;
    return x ^ (x >> 16u);
}
fn hash1(x: u32) -> f32 { return f32(hashU(x) >> 8u) / 16777216.0; }
fn byteAt(v: u32, i: u32) -> f32 { return f32((v >> (i * 8u)) & 255u) / 255.0; }
fn sbyteAt(v: u32, i: u32) -> f32 { return clamp(f32(bitcast<i32>(v << (24u - i * 8u)) >> 24u) / 127.0, -1.0, 1.0); }

fn vnoise(p: vec2f) -> f32 {
    let c = floor(p);
    var f = p - c;
    f = f * f * (3.0 - f * 2.0);
    let x = u32(i32(c.x) + 4096);
    let y = u32(i32(c.y) + 4096);
    let a = hash1(x + y * 8192u);
    let b = hash1(x + 1u + y * 8192u);
    let d = hash1(x + (y + 1u) * 8192u);
    let e = hash1(x + 1u + (y + 1u) * 8192u);
    return mix(mix(a, b, f.x), mix(d, e, f.x), f.y);
}

// ---------------------------------------------------------------- light and sky

const kSunColor = vec3f(1.62, 0.80, 0.46);
const kSkyLight = vec3f(0.20, 0.235, 0.50);
const kGroundLight = vec3f(0.20, 0.15, 0.25);

fn skyColor(d: vec3f, sun: vec3f) -> vec3f {
    let h = saturate(d.y);
    let flatD = normalize(d.xz + vec2f(1e-4, 0.0));
    let flatS = normalize(sun.xz);
    let west = 0.5 + 0.5 * dot(flatD, flatS);
    let low = mix(vec3f(0.86, 0.42, 0.56), vec3f(1.45, 0.72, 0.38), west * west * west);
    let mid = mix(vec3f(0.42, 0.27, 0.58), vec3f(0.80, 0.40, 0.50), west * west);
    let top = vec3f(0.07, 0.085, 0.26);
    var c = mix(low, mid, smoothstep(0.0, 0.24, h));
    c = mix(c, top, smoothstep(0.14, 0.80, h));
    let s = saturate(dot(d, sun));
    c += vec3f(1.3, 0.62, 0.25) * (0.35 * pow(s, 6.0) + 0.5 * pow(s, 60.0));
    return c;
}

fn withFog(c: vec3f, toPoint: vec3f, dist: f32, sun: vec3f) -> vec3f {
    let d = toPoint / max(dist, 0.001);
    let f = 1.0 - exp(-max(dist - 14.0, 0.0) * 0.0068);
    let fog = skyColor(normalize(vec3f(d.x, max(d.y, 0.02), d.z)), sun);
    return mix(c, fog, f * 0.82);
}

// ---------------------------------------------------------------- splats

struct SplatOut {
    @builtin(position) position: vec4f,
    @location(0) color: vec3f,
    @location(1) uv: vec2f,
    @location(2) @interpolate(flat) seed: f32,
    @location(3) @interpolate(flat) soft: f32,
    @location(4) @interpolate(flat) glint: f32,
}

// The logo is lit by itself, and each of its dabs carries two colours: "albedo" in the warm, and "light" once the frost has come by.
fn logoDab(O: Object, s: Splat, start: SplatOut, uv: vec2f, at: vec3f, n: vec3f, view: vec3f) -> SplatOut {
    var out = start;
    var p = at;
    let kind = (s.misc >> 16u) & 255u;
    let time = F.camPos.w;
    let since = O.logo.x - byteAt(s.light, 3u);
    let cold = smoothstep(0.0, 0.05, since);
    let grown = smoothstep(0.0, 0.12, O.logo.y * 1.12 - byteAt(s.albedo, 3u));
    let wait = 0.55 * saturate(0.5 - 0.09 * s.px) + 0.25 * out.seed;
    let gone = saturate((O.logo.z * 1.45 - wait) / 0.65);
    let size = O.params.x;
    let right = F.camRight.xyz;
    let up = F.camUp.xyz;
    let curl = out.seed * 40.0 + gone * 5.0;
    p += (right * (2.6 + 1.2 * sin(curl)) + up * (1.1 + 1.0 * cos(curl * 1.3))) * (size * gone * gone);

    let facing = normalize(n + view * 0.45);
    var side = cross(facing, up);
    if (length(side) < 0.05) { side = right; } else { side = normalize(side); }
    let over = cross(side, facing);
    let turn = out.seed * 6.28;
    let cs = cos(turn);
    let sn = sin(turn);
    var radius = s.radius * size * grown * (1.0 - gone);
    if (radius > 0.0) {
        radius = max(radius, length(F.camPos.xyz - p) * F.camUp.w * 1.5 / F.camForward.w * min(grown * 4.0, 1.0) * (1.0 - gone));
    } else { radius = 0.0; }
    let q = p + (side * cs + over * sn) * (uv.x * radius) + (over * cs - side * sn) * (uv.y * radius);
    out.position = F.viewProj * vec4f(q, 1.0);

    let warm = vec3f(byteAt(s.albedo, 0u), byteAt(s.albedo, 1u), byteAt(s.albedo, 2u));
    let ice = vec3f(byteAt(s.light, 0u), byteAt(s.light, 1u), byteAt(s.light, 2u));
    var c = mix(warm * warm, ice * ice, cold);
    let form = dot(n, normalize(up * 0.75 - right * 0.45 + F.camForward.xyz * -0.75));
    c = c * ((0.50 + 0.68 * saturate(form)) * byteAt(s.misc, 0u));
    let gleam = pow(saturate(dot(n, normalize(up * 0.55 - right * 0.35 + view))), 40.0);
    let band = pow(0.5 + 0.5 * sin(s.px * 1.9 + s.py * 1.1 - time * 2.3), 24.0);
    if (kind == KIND_ICE) {
        let hue = s.px * 0.55 - s.py * 0.35 + time * 0.22 + dot(n, right) * 0.35;
        let rainbow = 0.5 + 0.5 * cos(6.28 * (hue + vec3f(0.0, 0.33, 0.67)));
        c = c * (0.82 + rainbow * 0.34);
        c += vec3f(0.75, 0.92, 1.0) * (0.55 * gleam + 1.1 * band);
    } else {
        c += vec3f(1.0, 0.95, 0.88) * select(0.0, 0.45 * gleam, kind == KIND_SHINY);
        c += vec3f(0.55, 0.80, 1.0) * (0.30 * band * cold);
    }
    c += vec3f(0.45, 0.85, 1.25) * (1.5 * exp(-since * since * 1400.0) * step(0.001, O.logo.x));
    let twinkle = hash1(s.normal ^ (s.albedo * 31u) ^ (u32(i32(time * 5.0 + out.seed * 5.0)) * 7919u));
    if (cold > 0.5 && twinkle > select(0.9988, 0.996, kind == KIND_ICE)) { out.glint = 2.6 * (1.0 - gone); }
    out.color = c;
    return out;
}

// Each "instance" is a chunk of up to kChunk splats (see renderer.js) of one object.
@vertex
fn splatVertex(@builtin(vertex_index) vid: u32, @builtin(instance_index) which: u32) -> SplatOut {
    var out: SplatOut;
    let chunk = chunks[which];
    let O = objects[chunk.x];
    let dab = chunk.y + (vid >> 2u);
    if (dab >= O.count) { // the last chunk of an object is seldom full
        out.position = vec4f(0.0, 0.0, -2.0, 1.0);
        return out;
    }
    let s = splats[O.first + dab];
    let corner = vid & 3u;
    let uv = vec2f(select(-1.0, 1.0, (corner & 1u) != 0u), select(-1.0, 1.0, (corner & 2u) != 0u));
    let seedBits = (s.normal >> 24u) + (s.albedo << 8u) + dab * 977u;
    let seed = byteAt(s.normal, 3u);
    let kind = (s.misc >> 16u) & 255u;
    var ao = byteAt(s.misc, 0u);
    let strand = kind == KIND_FUR;
    let stream = kind == KIND_STREAM;
    let pool = kind == KIND_POOL;
    let stretch = 1.0 + select(2.0, 11.0, strand || stream) * byteAt(s.misc, 1u);
    let time = F.camPos.w;

    var p = (O.model * vec4f(s.px, s.py, s.pz, 1.0)).xyz;
    var n = normalize((O.model * vec4f(sbyteAt(s.normal, 0u), sbyteAt(s.normal, 1u), sbyteAt(s.normal, 2u), 0.0)).xyz);
    var crest = 0.0;
    if (pool) { // rings spread from where the water falls in, over a little chop
        let come = byteAt(s.albedo, 3u) * 3.0;
        let calm = 1.0 / (1.0 + 1.3 * come);
        let run = normalize(n.xz + vec2f(1e-5, 0.0));
        let phase = come * 25.0 - time * 8.5 + 1.3 * sin(p.x * 4.3 + p.z * 1.9 + time * 0.7) + 1.3 * sin(p.z * 5.1 - p.x * 2.3 - time * 0.9);
        let slope = cos(phase) * 0.30 * calm;
        let chop = vec2f(sin(p.x * 8.0 + p.z * 5.0 + time * 2.6), sin(p.z * 9.0 - p.x * 4.0 - time * 2.1)) * 0.06;
        n = normalize(vec3f(chop.x - run.x * slope, 1.0, chop.y - run.y * slope));
        crest = smoothstep(0.55, 1.0, sin(phase)) * calm;
        p.y += sin(phase) * 0.014 * calm;
    }
    let toEye = F.camPos.xyz - p;
    let dist = length(toEye);
    let view = toEye / max(dist, 0.001);
    let ndv = dot(n, view);

    out.uv = uv;
    out.seed = seed;
    out.soft = byteAt(s.misc, 3u);
    out.glint = 0.0;
    out.color = vec3f(0.0);
    let snow = kind == KIND_SNOW || kind == KIND_GROUND;
    let billboard = kind == KIND_FLAKE || kind == KIND_GLOW;
    if (!billboard && !stream && ndv < select(-0.25, -0.75, strand)) { // facing away: throw it out early
        out.position = vec4f(0.0, 0.0, -2.0, 1.0);
        return out;
    }

    if (O.logo.w > 0.5) { return logoDab(O, s, out, uv, p, n, view); }

    // ---- where the dab sits
    var facing = view;
    if (!billboard) { facing = normalize(n + view * 0.45); }
    let along = select(vec3f(0.31, 0.21, 0.93), vec3f(0.0, -1.0, 0.0), kind == KIND_PLUSH);
    var side = cross(facing, along);
    if (length(side) < 0.05) { side = F.camRight.xyz; } else { side = normalize(side); }
    let up = cross(side, facing);
    let turn = (seed - 0.5) * select(6.28, 1.3, kind == KIND_PLUSH);
    let cs = cos(turn);
    let sn = sin(turn);
    var ax = side * cs + up * sn;
    var ay = up * cs - side * sn;
    if (strand || stream) {
        ay = n;
        ax = cross(n, view);
        if (length(ax) < 0.05) { ax = F.camRight.xyz; } else { ax = normalize(ax); }
    }
    var radius = s.radius * O.params.x;
    let pixel = dist * F.camUp.w * 2.0 / F.camForward.w;
    radius = max(radius, pixel * 0.75);
    let icyFloor = (kind == KIND_ICE || pool) && n.y > 0.6 && p.y < F.camPos.y;
    if (O.params.y < 0.5 && O.params.w < 0.5 && kind != KIND_GROUND && kind != KIND_FLAKE && !icyFloor) {
        radius *= smoothstep(0.25, 0.8, dist); // melt away from the lens
        // ...and from the line of sight, so the player is never hidden
        var look = F.focus.xyz - F.camPos.xyz;
        let reach = length(look);
        look = look / max(reach, 0.01);
        let along2 = -dot(toEye, look);
        if (along2 < reach - 0.30) {
            let off = length(toEye + look * along2);
            var hide = 1.0 - smoothstep(F.focus.w * 0.75, F.focus.w * 1.2, off);
            let level = select(-0.50, 0.15, n.y > 0.6);
            hide *= smoothstep(level, level + 0.25, p.y - F.focus.y);
            radius *= 1.0 - hide;
        }
    }
    let q = p + ax * (uv.x * radius / sqrt(stretch)) + ay * (uv.y * radius * sqrt(stretch));
    out.position = F.viewProj * vec4f(q, 1.0);

    // ---- one colour for the whole dab, like a brush stroke
    var albedo = vec3f(byteAt(s.albedo, 0u), byteAt(s.albedo, 1u), byteAt(s.albedo, 2u));
    albedo = albedo * albedo;
    let glow = byteAt(s.albedo, 3u);
    let L = F.sunDir.xyz;
    var lamp = vec3f(byteAt(s.light, 0u), byteAt(s.light, 1u), byteAt(s.light, 2u));
    lamp = lamp * lamp * 3.0;
    var sun = byteAt(s.light, 3u);
    if (O.params.y > 0.5) {
        lamp = O.lamp.xyz;
        let form = 0.30 + 0.95 * saturate(0.42 + 0.46 * n.y + 0.20 * ndv);
        lamp = lamp * (1.0 - O.params.w * (1.0 - form * (0.45 + 0.55 * ao)));
        sun = O.lamp.w;
    } else {
        if (F.beam.w > 0.0) { // headlights on the snow ahead
            let out2 = p - F.beam.xyz;
            let far = length(out2);
            let shine = out2 / max(far, 0.05);
            let cone = smoothstep(0.80, 0.98, dot(shine, F.beamDir.xyz));
            let catching = saturate(0.35 - 0.9 * dot(shine, n));
            lamp += vec3f(1.0, 0.62, 0.30) * (F.beam.w * cone * catching / (1.0 + 0.02 * far * far));
        }
        for (var i = 0u; i < 16u; i++) { // soft shadows of moving things
            let occ = F.occluders[i];
            if (occ.w <= 0.0) { continue; }
            let oc = occ.xyz - p;
            let d2 = dot(oc, oc);
            let t = dot(oc, L);
            let r2 = occ.w * occ.w;
            let miss = max(d2 - t * t, 0.0) / (r2 * (1.0 + 0.10 * max(t, 0.0)));
            if (t > -occ.w * 0.3) { sun *= 1.0 - 0.92 * exp(-miss * miss * 1.4) / (1.0 + 0.02 * t * t); }
            let under = exp(-d2 / (r2 * 1.7));
            ao *= 1.0 - 0.55 * under;
            lamp = lamp * (1.0 - 0.6 * F.sunDir.w * under);
        }
    }
    let ndl = dot(n, L);
    let soften = select(0.12, 0.35, snow || strand || kind == KIND_PLUSH);
    let diffuse = saturate((ndl + soften) / (1.0 + soften));
    var ambient = mix(kGroundLight, kSkyLight, n.y * 0.5 + 0.5);
    ambient += vec3f(0.17, 0.075, 0.09) * saturate(0.5 + 0.5 * dot(n, normalize(vec3f(L.x, 0.1, L.z))));
    if (O.params.y > 0.5) { ambient = ambient * (1.0 - O.params.z); }
    let light = kSunColor * (diffuse * sun) + ambient * (0.25 + 0.75 * ao) * ao + lamp;
    var c = albedo * light;

    let rim = 1.0 - saturate(ndv);
    if (strand) {
        let h = normalize(L + view);
        let th = dot(n, h);
        let shine = pow(sqrt(saturate(1.0 - th * th)), 24.0);
        let behind = pow(saturate(-dot(view, L)), 3.0);
        c += albedo * kSunColor * (sun * (0.55 * shine + 0.9 * behind)) + ambient * (0.035 * shine);
    } else if (kind == KIND_PLUSH) {
        c += albedo * (ambient + kSunColor * 0.45 * sun) * (rim * rim * 1.1);
    } else if (snow) {
        let sparkle = hash1(seedBits + u32(i32(dot(view, vec3f(91.0, 57.0, 73.0)) * 0.9 + 300.0)));
        if (sparkle > 0.9965 && dist < 26.0) { out.glint = 0.6 + 2.4 * sun; }
    } else if (kind == KIND_SHINY) {
        let h = normalize(L + view);
        c += kSunColor * (sun * 0.9 * pow(saturate(dot(n, h)), 70.0));
        let r = n * (2.0 * ndv) - view;
        if (F.mouth.w <= 0.0) {
            let top = pow(saturate(dot(n, normalize(view + vec3f(0.15, 0.9, 0.1)))), 18.0);
            c = c * 1.5 + lamp * (albedo * 1.6 + vec3f(0.10)) * (0.10 + 1.3 * top + 0.5 * rim * rim * rim);
        } else { c = mix(c, skyColor(r, L), 0.04 + 0.45 * rim * rim * rim); }
    } else if (kind == KIND_MIRROR) {
        let r = n * (2.0 * ndv) - view;
        let snowfield = mix(vec3f(0.50, 0.42, 0.55), vec3f(0.16, 0.17, 0.27), smoothstep(0.0, 0.75, -r.y));
        var seen = mix(snowfield, skyColor(r, L), smoothstep(-0.03, 0.05, r.y));
        seen = seen * (1.0 - 0.55 * exp(-r.y * r.y * 90.0));
        c = albedo * (seen * (0.45 + 0.55 * ao) + lamp * 0.35) + kSunColor * (sun * 1.2 * pow(saturate(dot(n, normalize(L + view))), 160.0));
    } else if (kind == KIND_ICE) {
        let gleam = lamp + ambient * (0.4 * ao);
        let top = pow(saturate(dot(n, normalize(view + vec3f(0.15, 1.0, 0.1)))), 28.0);
        c += gleam * vec3f(0.45, 0.75, 0.95) * (0.08 + 0.35 * rim * rim * rim + 0.55 * top);
        let r = n * (2.0 * ndv) - view;
        let low = smoothstep(-0.25, 0.05, r.y) * (1.0 - smoothstep(0.12, 0.45, r.y));
        let a = r.x * 5.0 + r.z * 3.0;
        let b = r.z * 6.0 - r.x * 2.0;
        let glows = vec3f(0.10, 0.62, 0.90) * pow(0.5 + 0.5 * sin(a), 4.0) + vec3f(0.50, 0.22, 0.95) * pow(0.5 + 0.5 * sin(b + 1.0), 4.0);
        c += glows * (low * rim * F.sunDir.w * 0.8);
        c += albedo * (glow * (0.9 + 0.9 * rim));
        let sparkle = hash1(seedBits + u32(i32(dot(view, vec3f(91.0, 57.0, 73.0)) * 0.9 + 300.0)));
        if (sparkle > 0.997 && dist < 22.0) { out.glint = 0.35 + 1.2 * saturate(lamp.z); }
    } else if (pool) {
        let r = n * (2.0 * ndv) - view;
        let sky = skyColor(normalize(vec3f(r.x, max(r.y, 0.02), r.z)), L);
        c = mix(c, sky * (0.35 + 0.65 * ao), 0.10 + 0.62 * rim * rim * rim);
        c += (ambient * 0.8 + lamp * 0.45) * vec3f(0.62, 0.86, 1.0) * (crest * 0.42);
        c += kSunColor * (sun * 1.6 * pow(saturate(dot(n, normalize(L + view))), 90.0));
    } else if (stream) { // the light comes through it
        let behind = pow(saturate(-dot(view, L)), 3.0);
        c = albedo * (kSkyLight * 1.25 + kSunColor * (sun * (0.28 + 0.9 * behind)) + lamp * 0.8 + vec3f(0.05, 0.07, 0.09));
        let flash = hash1(seedBits + u32(i32(time * 9.0 + seed * 9.0)) * 131u);
        if (flash > 0.94 && dist < 30.0) { out.glint = 0.5 + 1.2 * sun + 0.4 * saturate(lamp.z); }
    } else if (kind == KIND_GLOW) {
        let twinkle = 0.82 + 0.18 * sin(time * (1.3 + seed * 2.0) + seed * 40.0);
        c = albedo * (0.4 + 5.5 * glow * twinkle);
    } else if (kind == KIND_FLAKE) {
        c = albedo * (kSkyLight * 1.1 + kSunColor * 0.35);
    }
    let jitter = 0.93 + 0.14 * hash1(seedBits);
    c *= select(jitter, 1.0, kind == KIND_GLOW);
    out.color = mix(withFog(c, -toEye, dist, L), mix(c, F.haze.xyz, 1.0 - exp(-max(dist - 5.0, 0.0) * F.haze.w)), F.sunDir.w);
    return out;
}

@fragment
fn splatFragment(in: SplatOut) -> @location(0) vec4f {
    let r = length(in.uv);
    if (r > 1.0) { discard; }
    let bristle = sin(in.uv.x * 11.0 + in.seed * 60.0) * 0.5 + sin(in.uv.x * 23.0 - in.seed * 90.0) * 0.3;
    let edge = r + bristle * 0.10 * (1.0 - in.soft);
    var alpha = 1.0 - smoothstep(0.86 - 0.80 * in.soft, 1.0, edge);
    let grain = fract(52.9829189 * fract(dot(in.position.xy, vec2f(0.06711056, 0.00583715))));
    alpha = saturate(alpha + (grain - 0.5) * 0.24 * step(0.02, alpha));
    if (alpha < 0.06) { discard; }
    var c = in.color * (1.0 + 0.045 * bristle);
    c += vec3f(1.0, 0.92, 0.95) * (in.glint * exp(-r * r * 90.0));
    return vec4f(c, alpha);
}

// ---------------------------------------------------------------- sky

struct ScreenOut {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
}

@vertex
fn skyVertex(@builtin(vertex_index) vid: u32) -> ScreenOut {
    var out: ScreenOut;
    let p = vec2f(select(-1.0, 3.0, vid == 1u), select(-1.0, 3.0, vid == 2u));
    out.position = vec4f(p, 1.0, 1.0); // exactly at the far plane
    out.uv = p;
    return out;
}

@fragment
fn skyFragment(in: ScreenOut) -> @location(0) vec4f {
    let d = normalize(F.camForward.xyz + F.camRight.xyz * (in.uv.x * F.camRight.w) + F.camUp.xyz * (in.uv.y * F.camUp.w));
    var c = skyColor(d, F.sunDir.xyz);
    let h = max(d.y, 0.03);
    // Long brushed clouds catching the last light.
    let cp = d.xz / (h + 0.25);
    var cloud = vnoise(cp * vec2f(1.6, 4.0) + vec2f(F.camPos.w * 0.006, 3.0)) * 0.6 + vnoise(cp * vec2f(4.5, 11.0)) * 0.4;
    cloud = smoothstep(0.52, 0.86, cloud) * smoothstep(0.03, 0.2, d.y) * (1.0 - smoothstep(0.45, 0.9, d.y));
    c = mix(c, vec3f(1.35, 0.62, 0.62), cloud * 0.55);
    // First stars.
    let sp = d.xz / (d.y + 0.6) * 90.0;
    let cell = floor(sp);
    let sh = u32(i32(cell.x) + 2048) + u32(i32(cell.y) + 2048) * 4096u;
    if (hash1(sh) > 0.978) {
        let o = sp - cell - vec2f(0.3 + 0.4 * hash1(sh + 7u), 0.3 + 0.4 * hash1(sh + 13u));
        let tw = 0.7 + 0.3 * sin(F.camPos.w * 2.0 + 40.0 * hash1(sh + 3u));
        c += vec3f(1.0, 0.95, 0.9) * (tw * exp(-dot(o, o) * 60.0) * smoothstep(0.25, 0.6, d.y) * 1.4);
    }
    // From inside the cavern there is sky only through its mouth.
    let way = F.mouth.xyz - F.camPos.xyz;
    let far = length(way);
    let edge = far / sqrt(far * far + F.mouth.w * F.mouth.w);
    var open = smoothstep(edge - 0.02, edge, dot(d, way / max(far, 0.01)));
    if (F.mouth.w <= 0.0) { open = 0.0; }
    c = mix(c, F.haze.xyz * 0.27, F.sunDir.w * (1.0 - open));
    return vec4f(c, 1.0);
}

// ---------------------------------------------------------------- finishing touches

struct Post { texel: vec4f }

@group(0) @binding(0) var<uniform> P: Post;
@group(0) @binding(1) var linearly: sampler;
@group(0) @binding(2) var src: texture_2d<f32>;
@group(0) @binding(3) var blurred: texture_2d<f32>;

@vertex
fn postVertex(@builtin(vertex_index) vid: u32) -> ScreenOut {
    var out: ScreenOut;
    let p = vec2f(select(-1.0, 3.0, vid == 1u), select(-1.0, 3.0, vid == 2u));
    out.position = vec4f(p, 0.0, 1.0);
    out.uv = vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
    return out;
}

@fragment
fn blurFragment(in: ScreenOut) -> @location(0) vec4f {
    var sum = vec3f(0.0);
    var total = 0.0;
    for (var i = -6; i <= 6; i++) {
        let w = exp(-f32(i * i) / 14.0);
        let c = textureSampleLevel(src, linearly, in.uv + P.texel.xy * f32(i), 0.0).rgb;
        sum += min(c, vec3f(6.0)) * w;
        total += w;
    }
    return vec4f(sum / total, 1.0);
}

@fragment
fn finishFragment(in: ScreenOut) -> @location(0) vec4f {
    var c = textureSampleLevel(src, linearly, in.uv, 0.0).rgb;
    let b = textureSampleLevel(blurred, linearly, in.uv, 0.0).rgb;
    let q = in.uv - vec2f(0.5);
    let edge = dot(q, q);
    c = mix(c, b, 0.12 + 0.5 * smoothstep(0.16, 0.5, edge));
    c += max(b - vec3f(0.85), vec3f(0.0)) * 0.55;
    c *= 1.0 - 0.55 * edge;
    c = c * 1.05;
    c = (c * (c * 2.2 + 0.10)) / (c * (c * 1.95 + 0.75) + 0.10);
    let grey = dot(c, vec3f(0.3, 0.55, 0.15));
    c = mix(vec3f(grey), c, 1.10);
    let grain = hash1(u32(in.position.x) + u32(in.position.y) * 4096u + u32(P.texel.z * 24.0) * 7919u) - 0.5;
    return vec4f(saturate(c + grain * 0.012), 1.0);
}
