// Draws the game with WebGPU, in the same steps as Snojai/Render/Renderer.mm does with Metal.
const kSplatBytes = 32, kDrawBytes = 128, kFrameBytes = 480;
const kChunk = 128; // splats that are drawn as one piece
const kHdr = 'rgba16float', kDepth = 'depth32float', kSamples = 4, kBlurHeight = 270;

// A long list of splats in the graphics chip's memory. It can be more than every graphics chip promises to read
// as one piece. So it is kept in several overlapping ones, and any draw fits inside one of them.
class SplatStore {
  constructor(renderer, mostInDraw, size, mostBytes = Infinity) {
    const { limits } = renderer.device;
    this.renderer = renderer;
    this.size = size;
    this.most = Math.floor(Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize, mostBytes) / kSplatBytes);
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
    // The whole park fits in one piece of memory if the chip allows more than the usual 128 MB, and then it takes fewer draws.
    const room = name => Math.min(adapter.limits[name], 1 << 28);
    const requiredLimits = { maxStorageBufferBindingSize: room('maxStorageBufferBindingSize'), maxBufferSize: room('maxBufferSize') };
    const device = await adapter.requestDevice({ requiredFeatures: timed ? ['timestamp-query'] : [], requiredLimits });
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
    this.objectLayout = layout([0, 1].map(binding => ({ binding, visibility: VERTEX, buffer: { type: 'read-only-storage' } })));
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
    this.drawRoom = this.chunkRoom = 0;
    // Every dab is two triangles over four corners; all chunks share one index list.
    const index = new Uint16Array(kChunk * 6);
    for (let i = 0; i < kChunk; i++) index.set([0, 1, 2, 2, 1, 3].map(corner => i * 4 + corner), i * 6);
    this.indices = device.createBuffer({ size: index.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.indices, 0, index);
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
  }

  // Makes room for the mine, without filling it in yet. It is seldom full, so it is kept in smaller pieces.
  loadMine(most) { this.mine = new SplatStore(this, this.mostInDraw, most, 1 << 27); }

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

  // Cuts everything there is to draw into chunks, and puts them together into as few draws as possible. Safari takes a while
  // over each draw, in a process of its own where the page cannot see it, and a wide view has more than a thousand objects.
  // Returns the runs of chunks whose splats are in the same piece of memory. The order stays the same: nearest first.
  gather(numbers, count) {
    const runs = [], size = kDrawBytes / 4;
    let n = 0, run = null;
    for (let i = 0; i < count; i++) {
      const at = i * size + 28, dabs = numbers[at + 1], piece = [this.park, this.loose, this.mine][numbers[at + 2]].pieceAt(numbers[at]);
      numbers[at] -= piece.first;
      if (run?.piece !== piece) runs.push(run = { piece, start: n, end: n });
      const more = Math.ceil(dabs / kChunk);
      if (!this.chunks || (n + more) * 2 > this.chunks.length) {
        const bigger = new Uint32Array(Math.max(1 << 15, (n + more) * 4));
        if (this.chunks) bigger.set(this.chunks);
        this.chunks = bigger;
      }
      for (let from = 0; from < dabs; from += kChunk, n++) { this.chunks[n * 2] = i; this.chunks[n * 2 + 1] = from; }
      run.end = n;
    }
    return runs;
  }

  makeRoom(draws, chunks) {
    if (draws <= this.drawRoom && chunks <= this.chunkRoom) return;
    this.drawBuffer?.destroy();
    this.chunkBuffer?.destroy();
    this.drawRoom = Math.max(1024, this.drawRoom, draws * 2);
    this.chunkRoom = Math.max(8192, this.chunkRoom, chunks * 2);
    const storage = size => this.device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.drawBuffer = storage(this.drawRoom * kDrawBytes);
    this.chunkBuffer = storage(this.chunkRoom * 8);
    this.drawGroup = this.group(this.objectLayout, [{ buffer: this.drawBuffer }, { buffer: this.chunkBuffer }]);
  }

  // frame, draws and loose are bytes in the game's memory, laid out as in web/WebMain.cpp.
  draw(frame, draws, loose) {
    const { device } = this, { queue } = device, count = draws.byteLength / kDrawBytes;
    const list = draws.slice(), numbers = new Uint32Array(list.buffer), look = frame.slice(), time = new Float32Array(look.buffer)[19];
    const runs = this.gather(numbers, count), chunks = runs.length ? runs.at(-1).end : 0;
    this.makeRoom(count, chunks);
    queue.writeBuffer(this.frameBuffer, 0, look);
    if (chunks) {
      queue.writeBuffer(this.drawBuffer, 0, list);
      queue.writeBuffer(this.chunkBuffer, 0, this.chunks, 0, chunks * 2);
    }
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
    pass.setIndexBuffer(this.indices, 'uint16');
    if (chunks) pass.setBindGroup(2, this.drawGroup);
    for (const { piece, start, end } of runs) {
      pass.setBindGroup(1, piece.group);
      pass.drawIndexed(kChunk * 6, end - start, 0, 0, start);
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
