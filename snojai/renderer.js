// Draws the game with WebGPU, in the same steps as Snojai/Render/Renderer.mm does with Metal.
const kSplatBytes = 32, kDrawBytes = 256, kFrameBytes = 480, kObjectBytes = 112;
const kHdr = 'rgba16float', kDepth = 'depth32float', kSamples = 4, kBlurHeight = 270;

// A long list of splats in the graphics chip's memory. It can be more than every graphics chip promises to read
// as one piece. So it is kept in several overlapping ones, and any draw fits inside one of them.
class SplatStore {
  constructor(renderer, mostInDraw, size) {
    const { limits } = renderer.device;
    this.renderer = renderer;
    this.size = size;
    this.most = Math.floor(Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize) / kSplatBytes);
    this.step = this.most - mostInDraw;
    if (this.step <= 0) throw new Error('This graphics chip cannot hold the park.');
    this.pieces = []; // made when they are first needed
  }
  piece(i) {
    if (this.pieces[i]) return this.pieces[i];
    const { device, splatLayout } = this.renderer, first = i * this.step, count = Math.min(this.most, this.size - first);
    const buffer = device.createBuffer({ size: count * kSplatBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    return this.pieces[i] = { first, count, buffer, group: this.renderer.group(splatLayout, [{ buffer }]) };
  }
  // The piece that holds the whole of a draw that starts there.
  pieceAt(first) { return this.piece(Math.floor(first / this.step)); }
  // Takes splats from the game's memory, where all is a view of the whole list.
  write(all, first, count) {
    const slice = 1 << 19; // a little at a time, through ordinary memory: browsers differ on taking it from shared memory
    for (let from = first; from < first + count; from += slice) {
      const to = Math.min(from + slice, first + count), bytes = all.slice(from * kSplatBytes, to * kSplatBytes);
      for (let i = Math.max(0, Math.floor((from - this.most) / this.step) + 1); i * this.step < to; i++) this.writeInto(this.piece(i), bytes, from, to);
    }
  }
  writeInto(piece, bytes, from, to) {
    const a = Math.max(from, piece.first), b = Math.min(to, piece.first + piece.count);
    if (a >= b) return;
    this.renderer.device.queue.writeBuffer(piece.buffer, (a - piece.first) * kSplatBytes, bytes, (a - from) * kSplatBytes, (b - a) * kSplatBytes);
  }
}

export class Renderer {
  static async create(canvas) {
    if (!navigator.gpu) throw new Error('This browser has no WebGPU. Try the latest Chrome, or Safari 26 or later.');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('This browser has WebGPU, but could not find a graphics chip to use with it.');
    const timed = adapter.features.has('timestamp-query');
    const device = await adapter.requestDevice({ requiredFeatures: timed ? ['timestamp-query'] : [] });
    const answer = await fetch(new URL('shaders.wgsl', import.meta.url));
    if (!answer.ok) throw new Error('Could not load the shaders.');
    const r = new Renderer();
    await r.setUp(canvas, device, await answer.text(), timed);
    r.adapterInfo = adapter.info;
    return r;
  }

  async setUp(canvas, device, code, timed) {
    this.canvas = canvas;
    this.device = device;
    this.gpuMs = 0; // how long the graphics chip took over a recent frame, or 0 if the browser will not say
    this.context = canvas.getContext('webgpu');
    const format = navigator.gpu.getPreferredCanvasFormat();
    this.screenFormat = format + '-srgb';
    this.context.configure({ device, format, viewFormats: [this.screenFormat] });

    const { VERTEX, FRAGMENT } = GPUShaderStage;
    const layout = entries => device.createBindGroupLayout({ entries });
    this.frameLayout = layout([{ binding: 0, visibility: VERTEX | FRAGMENT, buffer: { type: 'uniform' } }]);
    this.splatLayout = layout([{ binding: 0, visibility: VERTEX, buffer: { type: 'read-only-storage' } }]);
    this.objectLayout = layout([{ binding: 0, visibility: VERTEX, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: kObjectBytes } }]);
    this.postLayout = layout([
      { binding: 0, visibility: FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: FRAGMENT, sampler: {} },
      { binding: 2, visibility: FRAGMENT, texture: {} },
      { binding: 3, visibility: FRAGMENT, texture: {} },
    ]);
    const module = device.createShaderModule({ code });
    const make = (vertex, fragment, target, layouts, world) => device.createRenderPipelineAsync({
      label: fragment,
      layout: device.createPipelineLayout({ bindGroupLayouts: layouts }),
      vertex: { module, entryPoint: vertex },
      fragment: { module, entryPoint: fragment, targets: [{ format: target }] },
      ...world,
    });
    const world = (softEdges, depthWriteEnabled, depthCompare) => ({
      multisample: { count: kSamples, alphaToCoverageEnabled: softEdges }, // soft dabs without sorting
      depthStencil: { format: kDepth, depthWriteEnabled, depthCompare },
    });
    [this.splatPipe, this.skyPipe, this.blurPipe, this.finishPipe] = await Promise.all([
      make('splatVertex', 'splatFragment', kHdr, [this.frameLayout, this.splatLayout, this.objectLayout], world(true, true, 'less')),
      make('skyVertex', 'skyFragment', kHdr, [this.frameLayout], world(false, false, 'less-equal')),
      make('postVertex', 'blurFragment', kHdr, [this.postLayout]),
      make('postVertex', 'finishFragment', this.screenFormat, [this.postLayout]),
    ]);

    const uniform = size => device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.frameBuffer = uniform(kFrameBytes);
    this.frameGroup = this.group(this.frameLayout, [{ buffer: this.frameBuffer }]);
    this.acrossBuffer = uniform(16);
    this.downBuffer = uniform(16);
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.drawRoom = 0;
    if (timed) {
      this.queries = device.createQuerySet({ type: 'timestamp', count: 2 });
      this.queryBuffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
      this.times = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    }
  }

  group(layout, resources) {
    return this.device.createBindGroup({ layout, entries: resources.map((resource, binding) => ({ binding, resource })) });
  }

  // Copies the finished park to the graphics chip. splats is a view of the game's memory. mostInDraw is
  // the size of the biggest draw, and mostLoose is how many splats may change from frame to frame.
  loadPark(splats, mostInDraw, mostLoose) {
    this.park = new SplatStore(this, mostInDraw, splats.byteLength / kSplatBytes);
    this.park.write(splats, 0, this.park.size);
    this.loose = new SplatStore(this, 0, mostLoose);
    this.mostInDraw = mostInDraw;

    // Every dab is two triangles over four corners; all clouds share one index list.
    this.indices = this.device.createBuffer({ size: mostInDraw * 24, usage: GPUBufferUsage.INDEX, mappedAtCreation: true });
    const index = new Uint32Array(this.indices.getMappedRange());
    for (let i = 0, k = 0, v = 0; i < mostInDraw; i++, v += 4) {
      index[k++] = v; index[k++] = v + 1; index[k++] = v + 2;
      index[k++] = v + 2; index[k++] = v + 1; index[k++] = v + 3;
    }
    this.indices.unmap();
  }

  // Makes room for the mine, without filling it in yet.
  loadMine(most) { this.mine = new SplatStore(this, this.mostInDraw, most); }

  fitTargets(width, height) {
    if (this.width === width && this.height === height) return;
    this.width = this.canvas.width = width;
    this.height = this.canvas.height = height;
    for (const t of this.targets ?? []) t.destroy();
    this.targets = [];
    const { RENDER_ATTACHMENT, TEXTURE_BINDING } = GPUTextureUsage;
    const texture = (w, h, format, sampleCount) => {
      const t = this.device.createTexture({ size: [w, h], format, sampleCount, usage: RENDER_ATTACHMENT | (sampleCount > 1 ? 0 : TEXTURE_BINDING) });
      this.targets.push(t);
      return t.createView();
    };
    const blurWidth = Math.max(1, Math.floor(kBlurHeight * width / height));
    this.msaaColor = texture(width, height, kHdr, kSamples);
    this.msaaDepth = texture(width, height, kDepth, kSamples);
    this.scene = texture(width, height, kHdr, 1);
    this.blurA = texture(blurWidth, kBlurHeight, kHdr, 1);
    this.blurB = texture(blurWidth, kBlurHeight, kHdr, 1);
    this.blurWidth = blurWidth;
    const post = (step, a, b) => this.group(this.postLayout, [{ buffer: step }, this.sampler, a, b]);
    this.acrossGroup = post(this.acrossBuffer, this.scene, this.scene);
    this.downGroup = post(this.downBuffer, this.blurA, this.blurA);
    this.finishGroup = post(this.acrossBuffer, this.scene, this.blurB);
  }

  // frame, draws and loose are bytes in the game's memory, laid out as in web/WebMain.cpp.
  draw(frame, draws, loose) {
    const { device } = this, { queue } = device, count = draws.byteLength / kDrawBytes;
    if (count > this.drawRoom) {
      this.drawBuffer?.destroy();
      this.drawRoom = Math.max(1024, count * 2);
      this.drawBuffer = device.createBuffer({ size: this.drawRoom * kDrawBytes, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.drawGroup = this.group(this.objectLayout, [{ buffer: this.drawBuffer, size: kObjectBytes }]);
    }
    const list = draws.slice(), numbers = new Uint32Array(list.buffer), look = frame.slice(), time = new Float32Array(look.buffer)[19];
    queue.writeBuffer(this.frameBuffer, 0, look);
    if (count) queue.writeBuffer(this.drawBuffer, 0, list);
    this.loose.write(loose, 0, loose.byteLength / kSplatBytes);
    queue.writeBuffer(this.acrossBuffer, 0, new Float32Array([1 / this.blurWidth, 0, time, 0]));
    queue.writeBuffer(this.downBuffer, 0, new Float32Array([0, 1 / kBlurHeight, time, 0]));

    const commands = device.createCommandEncoder();
    const timing = this.queries && this.times.mapState === 'unmapped';

    // ---- the park
    const pass = commands.beginRenderPass({
      colorAttachments: [{ view: this.msaaColor, resolveTarget: this.scene, loadOp: 'clear', storeOp: 'discard' }],
      depthStencilAttachment: { view: this.msaaDepth, depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'discard' },
      ...(timing && { timestampWrites: { querySet: this.queries, beginningOfPassWriteIndex: 0 } }),
    });
    pass.setPipeline(this.splatPipe);
    pass.setBindGroup(0, this.frameGroup);
    pass.setIndexBuffer(this.indices, 'uint32');
    let bound = null;
    for (let i = 0; i < count; i++) {
      const at = i * (kDrawBytes / 4) + kObjectBytes / 4, dabs = numbers[at + 1];
      const store = [this.park, this.loose, this.mine][numbers[at + 2]], piece = store.pieceAt(numbers[at]);
      const first = numbers[at] - piece.first;
      if (bound !== piece) pass.setBindGroup(1, (bound = piece).group);
      pass.setBindGroup(2, this.drawGroup, [i * kDrawBytes]);
      pass.drawIndexed(dabs * 6, 1, 0, 0, first);
    }
    pass.setPipeline(this.skyPipe);
    pass.draw(3);
    pass.end();

    // ---- the dreamy finish
    const post = (pipe, view, group, last) => {
      const p = commands.beginRenderPass({
        colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }],
        ...(last && timing && { timestampWrites: { querySet: this.queries, endOfPassWriteIndex: 1 } }),
      });
      p.setPipeline(pipe);
      p.setBindGroup(0, group);
      p.draw(3);
      p.end();
    };
    post(this.blurPipe, this.blurA, this.acrossGroup);
    post(this.blurPipe, this.blurB, this.downGroup);
    post(this.finishPipe, this.context.getCurrentTexture().createView({ format: this.screenFormat }), this.finishGroup, true);
    if (timing) {
      commands.resolveQuerySet(this.queries, 0, 2, this.queryBuffer, 0);
      commands.copyBufferToBuffer(this.queryBuffer, 0, this.times, 0, 16);
    }
    queue.submit([commands.finish()]);
    if (timing) this.times.mapAsync(GPUMapMode.READ).then(() => {
      const [began, ended] = new BigUint64Array(this.times.getMappedRange());
      if (ended > began) this.gpuMs = Number(ended - began) / 1e6;
      this.times.unmap();
    }).catch(() => {}); // the page is closing
  }
}
