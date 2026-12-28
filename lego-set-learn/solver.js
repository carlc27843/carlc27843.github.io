// The placement core (C++ compiled to wasm): draws bricks the way the booklet does, scores them against the
// page and looks for better places for one brick.
const KIND = { stud: 0, hole: 1, axle: 2, hinge: 3, ball: 4, fixed: 5 };
const SUB = { stud: 0, open: 1, hole: 2, tube: 3, post: 4, pin: 5, axle: 6, bar: 7, socket: 8, cross: 9, clip: 10 };

export const LENS = 4300;      // distance of the booklets' camera; runs without z0 were fitted without perspective

export class Solver {
  static async load(source) {
    const { instance } = await WebAssembly.instantiate(source, {});
    const s = new Solver(); s.x = instance.exports; s.subs = { ...SUB }; s.x.alloc(0); s.base = null;
    return s;
  }
  put(typed) { const p = this.x.alloc(typed.byteLength); new Uint8Array(this.x.memory.buffer).set(new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength), p); return p; }
  setParts({ parts, body }, colors) {
    for (const p of parts) {
      const con = new Float32Array(p.con.length * 10);
      p.con.forEach((c, i) => {
        if (!(c[1] in this.subs)) this.subs[c[1]] = 20 + Object.keys(this.subs).length;
        con.set([KIND[c[0]], this.subs[c[1]], c[2] === 'on' ? 1 : c[2] === 'in' ? 2 : 0, ...c.slice(3)], i * 10);
      });
      const g = p.solid, d = g.dim;
      this.x.add_part(this.put(new Int16Array(body, p.tri[0], p.tri[1] * 6)), p.tri[1], this.put(con), p.con.length, this.put(new Float32Array(p.sym.flat())), p.sym.length,
        this.put(new Uint8Array(body, g.grid, d[0] * d[1] * d[2])), ...d, ...g.lo, this.put(new Int16Array(body, g.pts[0], g.pts[1] * 3)), g.pts[1], g.r);
    }
    for (const [c, v] of Object.entries(colors)) this.x.set_color(+c, ...v.rgb, v.lite ? 1 : 0);
    this.scratch = this.x.alloc(14 * 4 * 64); this.base = this.x.mark();
  }
  // image: RGBA pixels of the step's picture at the solver's scale. view: from run.json.
  setPicture(image, view) {
    const x = this.x, { width: w, height: h } = image; x.release(this.base);
    x.set_picture(this.put(image.data), w, h, x.alloc(w * h * 4 * 14));
    this.floats().set(view.R, this.scratch >> 2); x.set_view(this.scratch, view.s, view.ox, view.oy, view.z0 ?? 0, view.z0 == null ? 0 : LENS); this.size = w * h;
  }
  floats() { return new Float32Array(this.x.memory.buffer); }
  // bricks: [{ part, color, pose }], part as an index into parts
  setModel(bricks) { this.x.clear_model(); for (const b of bricks) { this.floats().set(b.pose, this.scratch >> 2); this.x.add_brick(b.part, b.color, this.scratch); } }
  // Share of the picture that the model does not explain, 0 to 1.
  unexplained(skip = -1) { return this.x.draw(skip); }
  brickError(k) { this.x.brick_error(k, this.scratch); const f = this.floats(), i = this.scratch >> 2; return { pixels: f[i], error: f[i + 1] }; }
  clashes(part, pose, skip = -1) { this.floats().set(pose, this.scratch >> 2); return !!this.x.clashes(part, this.scratch, skip); }
  // Every connecting pose for a brick in the current model: [{ pose, links }]
  places(part, skip = -1) {
    const m = this.x.mark(), n = this.x.places(part, skip, this.scratch), at = new Uint32Array(this.x.memory.buffer)[this.scratch >> 2] >> 2, f = this.floats(), out = [];
    for (let i = 0; i < n; i++) out.push({ pose: [...f.slice(at + 13 * i, at + 13 * i + 12)], links: f[at + 13 * i + 12] }); this.x.release(m); return out;
  }
  // Share of the picture explained if one brick were added to the model of the last unexplained() call, which returned `left`.
  explained(part, color, pose, left) { this.floats().set(pose, this.scratch >> 2); return 1 - left - this.x.gain(part, color, this.scratch) / this.x.picture_error(); }
  // Best places for a brick, best first: [{ pose, score, pixels }]
  rank(part, color, skip = -1, k = 8) {
    const n = this.x.rank(part, color, skip, k, this.scratch), f = this.floats(), out = [];
    for (let i = 0; i < n; i++) { const o = (this.scratch >> 2) + 14 * i; out.push({ pose: [...f.slice(o, o + 12)], score: f[o + 12], pixels: f[o + 13] }); }
    return out;
  }
}
