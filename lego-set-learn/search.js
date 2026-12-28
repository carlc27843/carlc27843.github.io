// Solves a booklet again from any step onward, keeping corrected bricks where they are. Runs core.wasm; works in a browser, a worker and Node.
//
//   const S = await Search.load(wasmBytes);
//   S.setParts(parts, body, run.colors);                       // as readParts() in data.js returns them
//   for await (const r of S.resolve(run, { from, fixed, picture })) show(r);
//
// from:    index in run.steps of the first step to solve again
// fixed:   Map or object, inst -> { pose, part?, color? }; a brick with pose null is taken out. Poses are in the frame of the step that adds the brick
//          (or of step `at`, an index, if given). They are never moved. `add` puts in a brick that the run does not have, at that step.
// picture: async (stepIndex) => { width, height, data } (RGBA), the step's picture at the solver's scale, as in run.steps[i].view
// Each result: { index, parts: [[inst, pose]], main: [[inst, pose]] | null, left, moved: [inst], view, ms }. Leave the loop to stop.
const KIND = { stud: 0, hole: 1, axle: 2, hinge: 3, ball: 4, fixed: 5 };
const GROUP = 1 << 20, SLOTS = 2;
const STUD = new Set(['open|hole', 'open|post', 'open|tube', 'stud|hole', 'stud|tube']), AXLE = new Set(['axle|cross', 'axle|socket', 'bar|clip', 'bar|cross', 'pin|socket']);
const rad = Math.PI / 180;
function camera(az, el) {      // rows: right, down, forward
  const a = az * rad, e = el * rad, ca = Math.cos(a), sa = Math.sin(a), ce = Math.cos(e), se = Math.sin(e);
  return [ca, 0, -sa, -sa * se, ce, -ca * se, sa * ce, se, ca * ce];
}
const mul3 = (a, b) => { const o = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o.push(a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j]); return o; };
export const toCore = p => [p[0], p[1], p[2], p[4], p[5], p[6], p[8], p[9], p[10], p[3], p[7], p[11]];
export const fromCore = m => [m[0], m[1], m[2], m[9], m[3], m[4], m[5], m[10], m[6], m[7], m[8], m[11]];
const mul = (a, b) => { const o = []; for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) o.push(a[4 * r] * b[c] + a[4 * r + 1] * b[4 + c] + a[4 * r + 2] * b[8 + c] + (c === 3 ? a[4 * r + 3] : 0)); return o; };
const inverse = m => { const o = [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0]; for (let r = 0; r < 3; r++) o[4 * r + 3] = -(o[4 * r] * m[3] + o[4 * r + 1] * m[7] + o[4 * r + 2] * m[11]); return o; };
export const same = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < (i % 4 === 3 ? .5 : .02));
const ID = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

// Does this step begin another model of the same booklet? None of the bricks so far are in it, and none are set aside.
export function another(run, s) {
  if (!s || run.steps[s].main || run.steps[s - 1].main) return false; const b = new Set(run.steps[s - 1].parts.map(p => p[0])); return b.size > 0 && run.steps[s].parts.length > 0 && !run.steps[s].parts.some(p => b.has(p[0]));
}
// Carl's corrections (see FORMAT.md) as what resolve() needs. Missing bricks get numbers after the run's own.
export function plan(run, fixes) {
  const inst = run.inst.map(x => [...x]), fixed = new Map(); let from = run.steps.length;
  const at = (s, i) => (run.steps[s].parts.find(p => p[0] === i) ?? [])[1];
  for (const f of fixes) {
    const k = f.index; if (f.kind === 'note' || !(k in run.steps)) continue;
    if (f.kind === 'missing') { fixed.set(inst.length, { pose: f.pose, add: k, at: k }); inst.push([f.part, f.color]); from = Math.min(from, k); continue; }
    if (f.kind === 'misread_piece') { from = Math.min(from, k); continue; }
    const i = f.inst, first = run.steps.findIndex(s => s.new.includes(i)), old = fixed.get(i) ?? {}, F = { ...old };
    if (f.kind === 'extra') F.pose = null; else F.pose = f.pose ?? f.was;
    if (f.new_part) F.part = f.new_part; if (f.new_color !== undefined && f.new_color !== null) F.color = f.new_color;
    // go back to the step that added the brick, unless its section has moved since
    let j = first >= 0 && first <= k ? first : k; if (j < k && F.pose && !run.steps[j].parts.some(([q, p]) => q !== i && at(k, q) === p)) j = k;
    if (F.pose) F.at = j; fixed.set(i, F); from = Math.min(from, j);
  }
  // What was read wrongly changes only which pieces a step adds: two reads that were swapped change nothing.
  const reads = new Map(); for (const f of fixes) if (f.kind === 'misread_piece' && f.index in run.steps) reads.set(f.index, [...(reads.get(f.index) ?? []), f]);
  for (const [k, l] of reads) {
    const s = run.steps[k], find = e => run.inventory.find(v => String(v.id) === String(typeof e === 'object' && e ? e.id : e)), lost = [], got = [], is = (i, v) => run.inst[i][0] === v.part && run.inst[i][1] === v.color, free = new Set(s.new.filter(i => { const f = fixed.get(i); return !f || f.pose && !f.part; }));
    for (const f of l) {
      const a = find(f.was), b = find(f.element); if (!a?.part || !b?.part) continue;
      const alone = !(s.reads ?? []).some((r, n) => run.inventory[r.inv] === a && !l.some(x => x.read === n)) && l.filter(x => find(x.was) === a).length === 1, n = alone || !s.reads?.[f.read] ? s.new.filter(i => is(i, a)).length : s.reads[f.read].qty;
      for (let q = 0; q < n; q++) { lost.push(a); got.push(b); }
    }
    for (let q = 0; q < lost.length;) { const m = got.indexOf(lost[q]); if (m < 0) q++; else { lost.splice(q, 1); got.splice(m, 1); } }
    lost.forEach((a, q) => { const i = [...free].find(i => is(i, a)); if (i === undefined) return; free.delete(i); fixed.set(i, { ...fixed.get(i), part: got[q].part, color: got[q].color }); });
  }
  for (const [i, f] of fixed) if (i < run.inst.length) inst[i] = [f.part ?? inst[i][0], f.color ?? inst[i][1]];
  return { from, fixed, inst };
}
// Solves on from the first corrected step, or from step `from` with `state` ({ parts, main } as [[inst, pose]]) as the build before it.
//  Yields steps in the form of run.json, with inst and poses to go with them.
export async function* solveAgain(S, run, fixes, { picture, stop, from, state } = {}) {
  const p = plan(run, fixes); p.from = from ?? p.from; if (p.from >= run.steps.length) return;
  const poses = run.poses.map(x => x), key = m => m.map(v => Math.round(v * 1e4) / 1e4 + 0), known = new Map(poses.map((m, i) => [key(m).join(), i]));
  const id = m => { const k = key(m), q = k.join(); if (!known.has(q)) { known.set(q, poses.length); poses.push(k); } return known.get(q); }, list = l => l && l.map(([i, m]) => [i, id(m)]);
  const seen = new Set([...(state ? [...state.parts, ...(state.main ?? [])].map(x => x[0]) : []), ...run.steps.slice(0, p.from).flatMap(s => [...s.parts, ...(s.main ?? [])].map(x => x[0]))]);
  for await (const r of S.resolve({ ...run, inst: p.inst }, { from: p.from, fixed: p.fixed, picture, state })) {
    const s = run.steps[r.index], parts = list(r.parts), v = r.view, step = { ...s, parts, main: list(r.main), new: r.parts.map(x => x[0]).filter(i => !seen.has(i)), left: r.left == null ? null : Math.round(r.left * 1000) / 1000, alts: {}, moved: r.moved, fixed: r.parts.map(x => x[0]).filter(i => p.fixed.get(i)?.pose) };
    delete step.conf; delete step.why; if (v) { step.view = { ...s.view, R: [...v.R], s: v.s, ox: v.ox, oy: v.oy, z0: v.z0 }; step.px = r.px; }
    step.new.forEach(i => seen.add(i)); yield { index: r.index, step, inst: p.inst, poses, ms: r.ms }; if (stop?.()) return;
  }
}

export class Search {
  static async load(source) {
    const no = () => 0, imports = { wasi_snapshot_preview1: { fd_close: no, fd_seek: no, fd_write: no } };
    const m = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source);
    const s = new Search(); s.x = (await WebAssembly.instantiate(m, imports)).exports; s.x._initialize(); s.groups = 0; return s;
  }
  // Runs f with typed arrays copied into the core's memory; arrays wrapped as { out: Type, n } come back filled.
  call(name, ...args) {
    const x = this.x, held = [], outs = [];
    const a = args.map(v => {
      if (v && v.out) { const p = x.malloc(v.n * v.out.BYTES_PER_ELEMENT + 8); held.push(p); outs.push([p, v]); return p; }
      if (!ArrayBuffer.isView(v)) return v;
      const p = x.malloc(v.byteLength + 8); held.push(p); new Uint8Array(x.memory.buffer).set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), p); return p;
    });
    const r = x['core_' + name](...a), o = outs.map(([p, v]) => new v.out(x.memory.buffer.slice(p, p + v.n * v.out.BYTES_PER_ELEMENT)));
    held.forEach(p => x.free(p)); return outs.length ? [r, ...o] : r;
  }
  setParts(parts, body, colors) {
    const types = new Map(), kinds = [];
    for (const p of parts) for (const c of p.con) { const k = c.slice(0, 3).join('|'); if (!types.has(k)) { types.set(k, kinds.length); kinds.push(c); } }
    const n = kinds.length, fits = (p, q) => {
      if (p[0] === 'stud' && q[0] === 'hole') return STUD.has(p[1] + '|' + q[1]);
      if (p[0] !== q[0]) return false;
      if (p[0] === 'axle') return AXLE.has(p[1] + '|' + q[1]);
      return ['hinge', 'ball', 'fixed'].includes(p[0]) && p[1] === q[1] && p[2] === 'on' && q[2] === 'in';
    };
    const mate = new Uint8Array(n * n); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) mate[i * n + j] = fits(kinds[i], kinds[j]) || fits(kinds[j], kinds[i]);
    this.call('types', n, Int32Array.from(kinds, c => KIND[c[0]]), Uint8Array.from(kinds, c => (c[0] === 'hole' || c[0] === 'stud') && ['hole', 'stud', 'open'].includes(c[1])), mate);
    const pal = new Float64Array(3600).fill(128), lite = new Uint8Array(1200), A = camera(35, 35);
    for (const [c, v] of Object.entries(colors)) { pal.set(v.rgb, 3 * c); lite[c] = v.lite ? 1 : 0; }
    // the left face is drawn darker than the right one
    const sh1 = (1 - .905) / (A[0] - A[2]), up = [A[1], A[4], A[7]];
    this.call('palette', pal, lite, new Float64Array([...up, .905 + sh1 * A[0], sh1, .965]));
    this.index = {}; this.sym = []; this.con = parts.map(p => p.con.map(c => ({ type: types.get(c.slice(0, 3).join('|')), stud: c[0] === 'stud' || c[0] === 'hole', p: c.slice(4, 7), a: c.slice(7, 10) }))); this.mates = (a, b) => mate[a * n + b];
    parts.forEach((p, id) => {
      const N = p.tri[1] / 3, v = new Int16Array(body, p.tri[0], p.tri[1] * 6), b = new Int8Array(body, p.tri[0], p.tri[1] * 12), tri = new Float64Array(9 * N), nrm = new Float64Array(3 * N), col = new Int32Array(N), side = new Uint8Array(N); let k = 0;
      for (let i = 0; i < N; i++) {
        const q = []; for (let j = 0; j < 3; j++) for (let c = 0; c < 3; c++) q.push(v[(3 * i + j) * 6 + c] / 20);
        const a = [q[3] - q[0], q[4] - q[1], q[5] - q[2]], c = [q[6] - q[0], q[7] - q[1], q[8] - q[2]], m = [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]], L = Math.hypot(...m); if (L < 1e-6) continue;
        tri.set(q, 9 * k); for (let j = 0; j < 3; j++) nrm[3 * k + j] = m[j] / L;
        const own = v[18 * i + 3]; col[k] = own < 0 ? 16 : own; side[k] = b[36 * i + 11] ? 1 : 0; k++;
      }
      this.call('part', id, k, tri.subarray(0, 9 * k), nrm, col, side, p.con.length, new Float64Array(p.con.flatMap(c => [types.get(c.slice(0, 3).join('|')), ...c.slice(3)])), p.sym.length, new Float64Array(p.sym.flatMap(toCore)));
      this.index[p.id] = id; this.sym[id] = p.sym;
    });
  }
  list(A) { const ids = new Int32Array(2 * A.length + 2), M = new Float64Array(12 * A.length + 12); A.forEach((b, i) => { ids[2 * i] = b.part; ids[2 * i + 1] = b.color; M.set(toCore(b.pose), 12 * i); }); return [A.length, ids, M]; }
  viewRow(v, base) { return new Float64Array([v.pic, ...v.R, v.s, v.ox, v.oy, v.arrows ? 1 : 0, base, v.weight ?? 1, v.z0 ?? 0]); }
  // How deep in the picture the middle of the build lies: scale and position hold there, nearer bricks are drawn slightly larger.
  depth(R, poses) { return poses.reduce((n, p) => { const m = toCore(p); return n + (R[6] * m[9] + R[7] * m[10] + R[8] * m[11]) / poses.length; }, 0); }
  group(A) { const id = GROUP + this.groups++; this.call('group', id, ...this.list(A)); return id; }
  // The view of a step together with its picture; the last two pictures are kept.
  async see(run, s, picture) {
    const v = run.steps[s]?.view; if (!v) return null;
    this.held ??= []; let k = this.held.findIndex(h => h.s === s && h.run === run);
    if (k < 0) {
      const im = await picture(s); if (!im) return null;
      k = this.held.length < SLOTS ? this.held.length : this.held[0].used < this.held[1].used ? 0 : 1; this.call('image', k + 1, im.height, im.width, new Uint8Array(im.data.buffer, im.data.byteOffset, im.data.byteLength)); this.held[k] = { s, run, paper: this.call('paper', k + 1) };
    }
    this.held[k].used = this.clock = (this.clock ?? 0) + 1; return { ...v, z0: v.z0 ?? this.depth(v.R, run.steps[s].parts.map(([, p]) => run.poses[p])), pic: k + 1, paper: this.held[k].paper };
  }
  fitness(v, A) { return this.call('fitness', this.viewRow(v, 0), ...this.list(A)); }
  // Share of the picture that the bricks do not explain
  unexplained(v, A) { return this.call('draw', this.viewRow({ ...v, arrows: false }, 0), ...this.list(A), 0, 0, 0) / v.paper; }
  // For each brick: how many of its pixels show, and their error
  pixels(v, A) {
    const n = v.W * v.H, [, e, k] = this.call('draw', this.viewRow({ ...v, arrows: false }, 0), ...this.list(A), 0, { out: Float32Array, n }, { out: Int32Array, n }), o = A.map(() => [0, 0]);
    for (let i = 0; i < n; i++) if (k[i] >= 0) { o[k[i]][0]++; o[k[i]][1] += e[i]; } o.forEach(x => { x[1] = Math.round(x[1] * 10) / 10; }); return o;
  }
  // The recorded viewpoint, unless the corrected build clearly shows from another one.
  findView(v, A, search = true) {
    const B = this.list(A), row = this.viewRow({ ...v, arrows: false }, 0), [f, r] = (() => { const x = this.x, p = x.malloc(row.byteLength); new Float64Array(x.memory.buffer).set(row, p >> 3); const f = this.call('refine', p, ...B, v.s * .985, v.s * 1.015), o = new Float64Array(x.memory.buffer).slice(p >> 3, (p >> 3) + 17); x.free(p); return [f, o]; })();
    let best = { ...v, s: r[10], ox: r[11], oy: r[12], fit: f }; if (!search || f < .36 || A.length < 3) return best;
    const cubes = CUBE(), rot = [...cubes.map(c => mul3(camera(35, 35), c)), ...cubes.map(c => mul3(camera(-35, 35), c))];
    const [n, o] = this.call('register', v.pic, ...B, 1, new Float64Array([v.s]), rot.length, new Float64Array(rot.flat()), 4, v.s * .985, v.s * 1.015, { out: Float64Array, n: 24 });
    if (n && o[0] < f - .06) best = { ...v, R: rot[o[1]], s: o[2], ox: o[3], oy: o[4], z0: o[5], fit: o[0], turned: true };
    return best;
  }
  // Adds units (one brick each, or a ready-made group) to a build. Returns the whole build in placing order.
  // ahead: the next step's view, if it can help to choose.
  place(v, A, units, ahead = null, opt = {}) {
    const back = new Map(), nw = []; for (const u of units) { const id = u.length > 1 ? this.group(u) : u[0].part, c = u.length > 1 ? -1 : u[0].color; nw.push(id, c); }
    const total = A.length + units.reduce((n, u) => n + u.length, 0), k = v.arrows ? 0 : 1;
    const [n, ids, M, nr, rest] = this.call('place', ahead ? 2 : 1, new Float64Array([...this.viewRow(v, A.length), ...(ahead ? this.viewRow(ahead, A.length) : [])]), ...this.list(A), units.length, new Int32Array(nw), opt.beam ?? 10, opt.K ?? 8, 1, k, 0, 0, { out: Int32Array, n: 2 * total + 2 }, { out: Float64Array, n: 12 * total + 12 }, { out: Int32Array, n: 1 }, { out: Int32Array, n: 2 * units.length + 2 }, { out: Float64Array, n: 1 }, { out: Float64Array, n: 2 });
    const out = []; for (let i = A.length; i < n; i++) out.push({ part: ids[2 * i], color: ids[2 * i + 1], pose: fromCore(M.slice(12 * i, 12 * i + 12)) });
    return { added: out, left: nr[0] };
  }
  polish(v, A, loose) {
    if (v.arrows || loose.filter(Boolean).length < 2) return A;
    const x = this.x, [n, ids, M] = this.list(A), p = x.malloc(M.byteLength + 8); new Float64Array(x.memory.buffer).set(M, p >> 3); this.call('polish', this.viewRow(v, 0), n, ids, p, Uint8Array.from(loose)); const o = new Float64Array(x.memory.buffer).slice(p >> 3, (p >> 3) + 12 * n); x.free(p);
    return A.map((b, i) => loose[i] ? { ...b, pose: fromCore(o.slice(12 * i, 12 * i + 12)) } : b);
  }
  async *resolve(run, { from, fixed = {}, picture, state = null, now = () => performance.now() }) {
    const F = new Map(fixed instanceof Map ? fixed : Object.entries(fixed).map(([k, v]) => [+k, v]));
    const brick = i => { const f = F.get(i), [p, c] = run.inst[i] ?? []; return { i, part: this.index[f?.part ?? p], color: f?.color ?? c }; };
    const rec = l => new Map((l ?? []).map(([i, p]) => [i, run.poses[p]]));
    let prev = from ? run.steps[from - 1] : { parts: [], main: null }, cur = rec(prev.parts), main = prev.main ? rec(prev.main) : null;
    if (state) { cur = new Map(state.parts); main = state.main ? new Map(state.main) : null; }
    for (const m of [cur, main]) if (m) for (const i of [...m.keys()]) { const f = F.get(i); if (f?.pose === null) m.delete(i); else if (f?.pose && f.at === undefined) m.set(i, f.pose); }
    for (let s = from; s < run.steps.length; s++) {
      if (another(run, s)) { cur = new Map(); main = null; prev = { parts: [], main: null }; }
      const step = run.steps[s], t0 = now(), was = rec(prev.parts), wasMain = rec(prev.main), want = rec(step.parts), base = new Map(), units = [], moved = []; let byHand = [];
      // which build does this step go on with?
      const attach = !!main && !step.main, held = i => { const f = F.get(i); return f?.pose && (f.at ?? 0) <= s ? f.pose : null; }, start = !main && !!step.main && ![...want.keys()].some(i => was.has(i));
      if (start) { main = cur; cur = new Map(); } else if (attach) { const sec = [...cur].map(([i, pose]) => ({ ...brick(i), pose })); cur = main; main = null;
        const h = sec.find(b => F.get(b.i)?.at === s && held(b.i));      // one brick put right while its section is attached: the whole section goes with it
        if (h) { const T = mul(held(h.i), inverse(h.pose)); byHand = sec.map(b => [b.i, b === h ? held(b.i) : mul(T, b.pose)]); } else if (sec.length) units.push(sec); }
      const old = attach ? wasMain : start ? new Map() : was; let extra = F.size ? [...F].filter(([i, f]) => f.add === s && f.pose) : [];
      // A placed brick stays put. Only bricks that moved together in the recorded run, as a small build that swings or joins, move again.
      const turns = new Map(); for (const i of cur.keys()) { const a = old.get(i), b = want.get(i); if (a && b && a.some((v, n) => Math.abs(v - b[n]) > (n % 4 === 3 ? 3 : .05))) turns.set(i, mul(b, inverse(a))); }
      const together = i => { return turns.has(i) && [...turns].some(([j, T]) => j !== i && mul(T, old.get(i)).every((v, n) => Math.abs(v - want.get(i)[n]) < (n % 4 === 3 ? 5 : .15))); };
      for (const [i, p] of cur) { if (!want.has(i) && !held(i)) continue; const f = F.get(i), a = old.get(i); base.set(i, f?.pose && f.at === s ? f.pose : together(i) && [3, 7, 11].every(n => Math.abs(a[n] - p[n]) < 60) ? same(a, p) ? want.get(i) : mul(turns.get(i), p) : p); }      // corrected bricks swing along
      for (const [i, p] of byHand) base.set(i, p);
      const inUnit = new Set(units.flat().map(b => b.i)), fresh = [...want.keys()].filter(i => !cur.has(i) && !base.has(i) && !inUnit.has(i) && F.get(i)?.pose !== null);
      const pinned = new Set(); for (const i of fresh) { const p = held(i); if (p) { base.set(i, p); pinned.add(i); } } for (const [i, f] of extra) base.set(i, f.pose);
      const todo = fresh.filter(i => !pinned.has(i)), order = [...want.keys()];
      for (const [a, n] of step.units ?? []) { if (n < 2) continue; const u = order.slice(a, a + n).filter(i => todo.includes(i) && !F.get(i)?.part); if (u.length > 1) {      // without the bricks that were corrected
        units.push(u.map(i => ({ ...brick(i), pose: want.get(i) }))); u.forEach(i => todo.splice(todo.indexOf(i), 1)); } }
      if (!base.size) { const f = todo.length ? [todo.shift()] : units.length ? units.shift().map(b => b.i) : []; f.forEach(i => base.set(i, want.get(i))); }
      todo.forEach(i => units.push([{ ...brick(i), pose: want.get(i) }]));
      const nBase = [...base].map(([i, pose]) => ({ ...brick(i), pose })); let view = await this.see(run, s, picture), left = step.left;
      if (view && nBase.length) {
        view = this.lookFrom(view, nBase, want);
        if (units.length) {
          // What was recorded stands unless there is a reason to change it: a brick is in the way, what held it is gone, or the picture clearly speaks for another place.
          const stay = this.standing(nBase, units, want), lost = units.filter(u => !stay.includes(u)), full = [...nBase, ...stay.flat()],
            gain = [...F.values()].some(f => f.at === s || f.add === s) ? .02 : .002;      // how much more of the picture another place must explain; more at the corrected step, which has just been looked at
          let build = lost.length ? this.sort(lost, this.place(view, full, lost).added) : new Map();
          const all = m => [...nBase, ...units.flatMap(u => m.get(u) ?? u)], u = m => this.unexplained(view, all(m)); let best = u(build);
          let ahead = null; const nx = run.steps[s + 1];      // the next picture often shows better where a brick went, but it must not make this one fit worse
          if (nx?.view && !nx.view.arrows && !view.arrows && !!nx.main === !!step.main && nx.parts.some(([i]) => base.has(i))) { ahead = await this.see(run, s + 1, picture); if (ahead) { ahead = this.lookFrom(ahead, nBase, want, false); ahead = ahead.fit < Math.min(.42, view.fit + .06) ? { ...ahead, weight: .7 } : null; } }
          // Looking at the next picture as well can take twenty times as long (large plates on a wide floor): not when one picture alone is slow already.
          const t1 = now(), plain = view.arrows ? null : (lost.length ? null : this.oneByOne(view, all(build), units, now)) ?? this.place(view, nBase, units, null).added; if (now() - t1 > 1500) ahead = null;
          for (const a of view.arrows ? [] : ahead ? [ahead, null] : [null]) {      // bricks that hover over an arrow cannot be compared like this
            const other = this.sort(units, a ? this.place(view, nBase, units, a).added : plain), differ = units.filter(x => other.has(x) && !(build.get(x) ?? x).every((b, m) => this.alike(b, other.get(x)[m].pose)));
            if (!differ.length) continue;
            // A brick that would only turn where it sits needs a clearer reason: the pictures show too little of a print to tell its front from its back.
            const need = x => (build.get(x) ?? x).every((b, m) => [3, 7, 11].every(j => Math.abs(b.pose[j] - other.get(x)[m].pose[j]) < 1)) ? .02 : gain;
            const e = u(other); if (e < best - differ.reduce((n, x) => n + need(x), 0)) { build = other; best = e; continue; }
            for (const x of differ) { const trial = new Map(build).set(x, other.get(x)); if (all(trial).some((b, q, l) => l.length && other.get(x).includes(b) && this.blocked(b, l.filter(c => !other.get(x).includes(c))))) continue; const e = u(trial); if (e < best - need(x)) { build = trial; best = e; } }
          }
          const done = all(build), loose = done.map(b => build.size > 0 && [...build].some(([x, l]) => l.length === 1 && l[0] === b));
          const A = this.polish(view, done, loose); base.clear(); A.forEach(b => base.set(b.i, b.pose));
        }
        left = view.arrows ? null : this.unexplained(view, [...base].map(([i, pose]) => ({ ...brick(i), pose })));
      } else for (const u of units) for (const b of u) base.set(b.i, b.pose);
      for (const [i, p] of base) { const b = want.get(i); if (!b || !this.alike({ ...brick(i), pose: b }, p)) moved.push(i); }
      cur = base; prev = step;
      yield { index: s, parts: [...cur], main: main ? [...main] : null, left, px: view ? this.pixels(view, [...cur].map(([i, pose]) => ({ ...brick(i), pose }))) : [], recorded: step.left, moved, view, ms: now() - t0 };
    }
  }
  // The recorded viewpoint belongs to the recorded build, so it holds as long as the bricks are where they were. Otherwise it is lined up again,
  // and only a clearly better match may take it far away: a few bricks can look like many things.
  lookFrom(v, A, want, search = true) {
    if (v.arrows) return { ...v, fit: 1 };
    const rec = { ...v, fit: this.fitness({ ...v, arrows: false }, A) }; if (A.every(b => want.has(b.i) && this.alike({ ...b, pose: want.get(b.i) }, b.pose))) return rec;
    const w = this.findView(v, A, search && A.length > 8), far = w.turned || Math.hypot(w.ox - v.ox, w.oy - v.oy) > 6; return w.fit < rec.fit - (far ? .06 : 0) && !(far && A.length <= 8) ? w : rec;
  }
  // Which of the bricks that place() added belongs to which unit. Returns unit -> its bricks at their new poses.
  sort(units, added) {
    const spare = [...units], out = new Map();
    for (let k = 0; k < added.length;) {
      const is = u => u.every((b, m) => added[k + m] && added[k + m].part === b.part && added[k + m].color === b.color), c = spare.filter(is); if (!c.length) { k++; continue; }
      const u = c.find(u => this.alike(u[0], added[k].pose)) ?? c[0], at = k; spare.splice(spare.indexOf(u), 1); out.set(u, u.map((b, m) => ({ ...b, pose: added[at + m].pose }))); k += u.length;
    } return out;
  }
  blocked(b, others) { return others.length > 0 && this.call('clash', ...this.list(others), b.part, new Float64Array(toCore(b.pose)), .05, { out: Uint8Array, n: others.length })[0] > 0; }
  // Does one of these bricks hold the other?
  holds(a, b, studs = false) {
    const pts = x => { const m = x.pose, turn = v => [0, 1, 2].map(r => m[4 * r] * v[0] + m[4 * r + 1] * v[1] + m[4 * r + 2] * v[2]); return this.con[x.part].map(c => ({ ...c, a: turn(c.a), p: turn(c.p).map((v, r) => v + m[4 * r + 3]) })); }, B = pts(b);
    return pts(a).some(p => B.some(q => { if (!this.mates(p.type, q.type) || studs && !p.stud) return false; const d = p.p.map((v, r) => v - q.p[r]), dot = p.a[0] * q.a[0] + p.a[1] * q.a[1] + p.a[2] * q.a[2], len = Math.hypot(...d); if (p.stud) return len < 3 && dot > .95; const along = d[0] * q.a[0] + d[1] * q.a[1] + d[2] * q.a[2]; return Math.abs(dot) > .9 ? Math.sqrt(Math.max(len * len - along * along, 0)) < 3 && Math.abs(along) < 30 : len < 3; }));
  }
  // A brick put in by hand that hangs only from a clip, pin, hinge or ball: it can swing aside, so it is not in the way of a recorded brick.
  swings(b, others) { const on = others.filter(o => o !== b && (this.holds(o, b) || this.holds(b, o))); return on.length > 0 && !on.some(o => this.holds(o, b, true) || this.holds(b, o, true)); }
  // Many pieces at once, or several ready-made groups, can take minutes to place together. Where even one after the other is slow, that has to do:
  // each is looked up with all the others in their place. Returns null where placing them together is quick enough.
  oneByOne(view, A, units, now) {
    if (units.length < 5 && !(units.length > 2 && units.some(u => u.length > 1))) return null; const t = now(), out = [];
    for (const u of units) out.push(...this.place(view, A.filter(b => !u.includes(b)), [u], null, { beam: 1 }).added); return now() - t > 2500 ? out : null;
  }
  // The units that can stay where they were recorded, given the build as it is now.
  standing(A, units, want) {
    const there = b => want.has(b.i) && this.alike({ ...b, pose: want.get(b.i) }, b.pose), changed = A.filter(b => !there(b)); if (!changed.length) return [...units];
    const was = A.filter(b => want.has(b.i)).map(b => ({ ...b, pose: want.get(b.i) })), firm = changed.filter(b => want.has(b.i) || !this.swings(b, A)), ok = units.filter(u => !u.some(b => this.blocked(b, firm)));
    const reach = (from, list) => { const got = new Set(); let front = from; while (front.length) { const next = list.filter(u => !got.has(u) && u.some(b => front.some(a => this.holds(a, b)))); next.forEach(u => got.add(u)); front = next.flat(); } return got; };
    const before = reach(was, units), now = reach(A, ok); return ok.filter(u => now.has(u) || !before.has(u));
  }
  alike(b, pose) { return (this.sym[b.part] ?? [ID]).some(y => same(mul(b.pose, y), pose)); }
}
let cube = null;
function CUBE() {      // the 24 ways to turn a cube
  if (cube) return cube; cube = [];
  for (const p of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) for (let k = 0; k < 8; k++) {
    const m = new Array(9).fill(0); for (let r = 0; r < 3; r++) m[3 * r + p[r]] = k >> r & 1 ? -1 : 1;
    if (m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]) > 0) cube.push(m);
  } return cube;
}
