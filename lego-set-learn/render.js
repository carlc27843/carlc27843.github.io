// Draws the model with WebGPU: flat plastic colours and dark outlines, seen like in the booklet: from far away, with a slight perspective.
const SHADER = /* wgsl */`
struct View { r0: vec4f, r1: vec4f, r2: vec4f, a: vec4f, b: vec4f, c: vec4f };   // rotation; a = scale, offset x, offset y, line width; b = width, height, depth centre, depth range; c = middle of the picture x, y, depth there, camera distance (0: no perspective)
struct Brick { m0: vec4f, m1: vec4f, m2: vec4f, color: vec4f, line: vec4f, fade: vec4f };   // fade = how far to mix towards paper, layer: 1 in front of everything in layer 2, 0 for no layers
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> bricks: array<Brick>;
@group(0) @binding(2) var<storage, read> palette: array<vec4f>;
const PAPER = vec3f(0.93, 0.955, 0.97);

fn eye(p: vec3f) -> vec3f { return vec3f(dot(view.r0.xyz, p), dot(view.r1.xyz, p), dot(view.r2.xyz, p)); }
fn place(b: Brick, p: vec3f) -> vec3f { let v = vec4f(p, 1); return eye(vec3f(dot(b.m0, v), dot(b.m1, v), dot(b.m2, v))); }
fn clip(e: vec3f) -> vec4f {
  var p = e.xy * view.a.x + view.a.yz; var z = e.z;
  if (view.c.w > 0) { let g = view.c.w / (view.c.w + z - view.c.z); p = view.c.xy + (p - view.c.xy) * g; z = view.c.w * (1 - g); }      // this depth stays linear across the picture
  return vec4f(p.x / view.b.x * 2 - 1, 1 - p.y / view.b.y * 2, clamp((z - view.b.z) / view.b.w * 0.5 + 0.5, 0, 1), 1);
}
fn layer(z: f32, l: f32) -> f32 { return select(z, z * 0.5 + (l - 1) * 0.5, l > 0); }
struct Face { @builtin(position) pos: vec4f, @location(0) n: vec3f, @location(1) @interpolate(flat) color: vec4f, @location(2) @interpolate(flat) fade: vec4f };
@vertex fn faceV(@builtin(instance_index) i: u32, @location(0) p: vec4<i32>, @location(1) n: vec4f) -> Face {
  let b = bricks[i]; var o: Face;
  o.pos = clip(place(b, vec3f(p.xyz) * 0.05));
  let k = vec4f(n.xyz, 0); o.n = eye(vec3f(dot(b.m0, k), dot(b.m1, k), dot(b.m2, k)));
  o.color = b.color; if (p.w >= 0) { o.color = palette[p.w]; }
  o.pos.z = layer(o.pos.z, b.fade.y); o.fade = b.fade; return o;
}
@fragment fn faceF(v: Face) -> @location(0) vec4f {
  var n = normalize(v.n); if (n.z > 0) { n = -n; }
  let key = max(dot(n, normalize(vec3f(0.35, -0.8, -0.55))), 0.0);
  let shine = pow(max(dot(n, normalize(vec3f(0.18, -0.42, -0.9))), 0.0), 60.0);
  var c = v.color.rgb * (0.72 + 0.33 * key) + vec3f(0.05 * key + 0.10 * shine);
  c = mix(c, PAPER, v.fade.x);
  return vec4f(min(c, vec3f(1)), v.color.a);
}
struct Line { @builtin(position) pos: vec4f, @location(0) @interpolate(flat) color: vec4f };
@vertex fn lineV(@builtin(instance_index) i: u32, @builtin(vertex_index) k: u32, @location(0) a: vec4<i32>, @location(1) b: vec4<i32>) -> Line {
  let id = u32(view.r0.w); let q = bricks[id]; let ea = place(q, vec3f(a.xyz) * 0.05); let eb = place(q, vec3f(b.xyz) * 0.05);
  var d = (eb.xy - ea.xy) * view.a.x; let len = length(d); d = select(vec2f(1, 0), d / max(len, 1e-4), len > 1e-4);
  let end = f32(k & 1u); let side = f32((k >> 1u) & 1u) * 2 - 1; let w = view.a.w * q.line.w * 0.5;
  let e = mix(ea, eb, end) - vec3f(0, 0, 0.45); let push = d * (end * 2 - 1) * w * 0.5 + vec2f(-d.y, d.x) * side * w;
  var o: Line; o.pos = clip(e); o.pos.z = layer(o.pos.z, q.fade.y); o.pos.x += push.x / view.b.x * 2; o.pos.y -= push.y / view.b.y * 2; o.color = vec4f(mix(q.line.rgb, PAPER, q.fade.x * 0.75), 1); return o;
}
@fragment fn lineF(v: Line) -> @location(0) vec4f { return v.color; }
`;
const PAPER = { r: 0.93, g: 0.955, b: 0.97, a: 1 }, FLOATS = 24, MAX = 1400, VIEW = 256;

export class Renderer {
  static async create() {
    if (!navigator.gpu) throw new Error('This browser has no WebGPU. Use Safari on iOS 26 or newer, or a recent Chrome.');
    const adapter = await navigator.gpu.requestAdapter(); if (!adapter) throw new Error('WebGPU is switched off or not available on this device.');
    const r = new Renderer(); r.device = await adapter.requestDevice(); r.format = navigator.gpu.getPreferredCanvasFormat(); r.lost = r.device.lost; r.setup(); return r;
  }
  setup() {
    const d = this.device, module = d.createShaderModule({ code: SHADER });
    this.layout = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: 3, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 96 } }, { binding: 1, visibility: 1, buffer: { type: 'read-only-storage' } }, { binding: 2, visibility: 1, buffer: { type: 'read-only-storage' } }] });
    const layout = d.createPipelineLayout({ bindGroupLayouts: [this.layout] }), multisample = { count: 4 };
    const blend = { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one' } }, depth = { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less-equal' };
    this.faces = d.createRenderPipeline({ layout, multisample, depthStencil: { ...depth, depthBias: 1, depthBiasSlopeScale: 1 }, primitive: { topology: 'triangle-list', cullMode: 'none' },
      vertex: { module, entryPoint: 'faceV', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'sint16x4' }, { shaderLocation: 1, offset: 8, format: 'snorm8x4' }] }] },
      fragment: { module, entryPoint: 'faceF', targets: [{ format: this.format, blend }] } });
    this.lines = d.createRenderPipeline({ layout, multisample, depthStencil: depth, primitive: { topology: 'triangle-strip' },
      vertex: { module, entryPoint: 'lineV', buffers: [{ arrayStride: 16, stepMode: 'instance', attributes: [{ shaderLocation: 0, offset: 0, format: 'sint16x4' }, { shaderLocation: 1, offset: 8, format: 'sint16x4' }] }] },
      fragment: { module, entryPoint: 'lineF', targets: [{ format: this.format }] } });
    this.brickBuf = d.createBuffer({ size: MAX * FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.viewBuf = d.createBuffer({ size: MAX * VIEW, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.targets = new WeakMap();
  }
  setSet({ parts, body }, colors) {
    const d = this.device; this.shape?.destroy(); this.paletteBuf?.destroy(); this.parts = parts; this.colors = colors;
    this.shape = d.createBuffer({ size: (body.byteLength + 3) & ~3, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); d.queue.writeBuffer(this.shape, 0, body, 0, body.byteLength & ~3);
    const pal = new Float32Array(1200 * 4).fill(0.5); for (const [c, v] of Object.entries(colors)) pal.set([...v.rgb.map(x => x / 255), v.alpha / 255], c * 4);
    this.paletteBuf = d.createBuffer({ size: pal.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); d.queue.writeBuffer(this.paletteBuf, 0, pal);
    this.group = d.createBindGroup({ layout: this.layout, entries: [{ binding: 0, resource: { buffer: this.viewBuf, size: 96 } }, { binding: 1, resource: { buffer: this.brickBuf } }, { binding: 2, resource: { buffer: this.paletteBuf } }] });
  }
  target(canvas) {
    let t = this.targets.get(canvas);
    if (!t) { const ctx = canvas.getContext('webgpu'); ctx.configure({ device: this.device, format: this.format, alphaMode: 'opaque' }); this.targets.set(canvas, t = { ctx }); }
    if (t.w !== canvas.width || t.h !== canvas.height) {
      t.color?.destroy(); t.depth?.destroy(); t.w = canvas.width; t.h = canvas.height; const o = { size: [t.w, t.h], sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT };
      t.color = this.device.createTexture({ ...o, format: this.format }); t.depth = this.device.createTexture({ ...o, format: 'depth24plus' });
    }
    return t;
  }
  // bricks: [{ part, color, pose, fade, layer, line: [r,g,b], width }]; layer 1 is drawn over layer 2, wherever it is; cam: { R, s, x, y, and with perspective cx, cy, z0, lens } in canvas pixels
  draw(canvas, bricks, cam, lineWidth = 1.5) {
    const d = this.device, t = this.target(canvas), data = new Float32Array(Math.max(bricks.length, 1) * FLOATS), n = Math.min(bricks.length, MAX);
    let lo = 1e9, hi = -1e9;
    for (let i = 0; i < n; i++) {
      const b = bricks[i], c = this.colors[b.color] ?? { rgb: [128, 128, 128], alpha: 255 }, dark = c.lite, z = cam.R[6] * b.pose[3] + cam.R[7] * b.pose[7] + cam.R[8] * b.pose[11], r = this.parts[b.part].solid.r;
      lo = Math.min(lo, z - r); hi = Math.max(hi, z + r);
      data.set(b.pose, i * FLOATS); data.set([...c.rgb.map(x => x / 255), c.alpha / 255, ...(b.line ?? (dark ? [0.62, 0.64, 0.66] : [0.13, 0.13, 0.15])), b.width ?? 1, b.fade ?? 0, b.layer ?? 0, 0, 0], i * FLOATS + 12);
    }
    if (cam.lens) [lo, hi] = [lo, hi].map(z => cam.lens * (1 - cam.lens / (cam.lens + z - cam.z0)));
    d.queue.writeBuffer(this.brickBuf, 0, data);
    const R = cam.R, views = new Float32Array(Math.max(n, 1) * VIEW / 4);
    for (let i = 0; i < Math.max(n, 1); i++) views.set([R[0], R[1], R[2], i, R[3], R[4], R[5], 0, R[6], R[7], R[8], 0, cam.s, cam.x, cam.y, lineWidth, t.w, t.h, (lo + hi) / 2, Math.max(hi - lo, 1) / 2 + 2, cam.cx ?? 0, cam.cy ?? 0, cam.z0 ?? 0, cam.lens ?? 0], i * VIEW / 4);
    d.queue.writeBuffer(this.viewBuf, 0, views);
    const enc = d.createCommandEncoder(), pass = enc.beginRenderPass({ colorAttachments: [{ view: t.color.createView(), resolveTarget: t.ctx.getCurrentTexture().createView(), clearValue: PAPER, loadOp: 'clear', storeOp: 'discard' }],
      depthStencilAttachment: { view: t.depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' } });
    const clear = i => (this.colors[bricks[i].color]?.alpha ?? 255) < 255, order = [...Array(n).keys()].sort((a, b) => clear(a) - clear(b));
    pass.setPipeline(this.faces); pass.setBindGroup(0, this.group, [0]); pass.setVertexBuffer(0, this.shape);
    for (const i of order) { const p = this.parts[bricks[i].part]; if (p.tri[1]) { pass.setVertexBuffer(0, this.shape, p.tri[0], p.tri[1] * 12); pass.draw(p.tri[1], 1, 0, i); } }
    pass.setPipeline(this.lines);
    for (let i = 0; i < n; i++) { const p = this.parts[bricks[i].part]; if (p.edge[1]) { pass.setBindGroup(0, this.group, [i * VIEW]); pass.setVertexBuffer(0, this.shape, p.edge[0], p.edge[1] * 8); pass.draw(4, p.edge[1] / 2); } }
    pass.end(); d.queue.submit([enc.finish()]);
  }
  // A small picture of one part, as a 2D canvas. Read back from the GPU, which works in every browser.
  async thumb(part, color, size = 128) {
    const d = this.device, p = this.parts[part], R = [0.81915, 0, -0.57358, -0.32899, 0.81915, -0.46985, 0.46985, 0.57358, 0.67101];
    if (!this.small) { const o = { size: [size, size], format: this.format }; const tex = d.createTexture({ ...o, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC }); this.small = { width: size, height: size }; this.targets.set(this.small, { w: size, h: size, tex, ctx: { getCurrentTexture: () => tex }, color: d.createTexture({ ...o, sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT }), depth: d.createTexture({ ...o, format: 'depth24plus', sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT }) }); }
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (let k = 0; k < 8; k++) { const v = [0, 1, 2].map(j => p.box[(k >> j) & 1][j]), x = R[0] * v[0] + R[1] * v[1] + R[2] * v[2], y = R[3] * v[0] + R[4] * v[1] + R[5] * v[2]; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const s = Math.min(size * 0.88 / Math.max(x1 - x0, y1 - y0), 2.4 * size / 120);
    this.draw(this.small, [{ part, color, pose: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }], { R, s, x: size / 2 - s * (x0 + x1) / 2, y: size / 2 - s * (y0 + y1) / 2 }, 1.6);
    const row = Math.ceil(size * 4 / 256) * 256, b = d.createBuffer({ size: row * size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), e = d.createCommandEncoder();
    e.copyTextureToBuffer({ texture: this.targets.get(this.small).tex }, { buffer: b, bytesPerRow: row }, [size, size]); d.queue.submit([e.finish()]); await b.mapAsync(GPUMapMode.READ);
    const px = new Uint8Array(b.getMappedRange()), im = new ImageData(size, size), swap = this.format[0] === 'b';
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const i = y * row + 4 * x, o = 4 * (y * size + x); im.data[o] = px[i + (swap ? 2 : 0)]; im.data[o + 1] = px[i + 1]; im.data[o + 2] = px[i + (swap ? 0 : 2)]; im.data[o + 3] = 255; }
    b.destroy(); const out = Object.assign(document.createElement('canvas'), { width: size, height: size }); out.getContext('2d').putImageData(im, 0, 0); return out;
  }
}
