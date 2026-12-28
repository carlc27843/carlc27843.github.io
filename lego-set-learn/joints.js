// How bricks hold on to each other, for turning one on the joint that it hangs from: clips, bars, pins, hinges, balls and single studs.
import { mul } from './data.js?v=18';
const STUD = new Set(['open|hole', 'open|post', 'open|tube', 'stud|hole', 'stud|tube']), AXLE = new Set(['axle|cross', 'axle|socket', 'bar|clip', 'bar|cross', 'pin|socket']);
// Connection points as in parts.bin: [kind, sub, side, half length, x, y, z, axis x, y, z]
const into = (p, q) => {
  if (p[0] === 'stud' && q[0] === 'hole') return STUD.has(p[1] + '|' + q[1]); if (p[0] !== q[0]) return false;
  return p[0] === 'axle' ? AXLE.has(p[1] + '|' + q[1]) : p[1] === q[1] && p[2] === 'on' && q[2] === 'in';
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], minus = (a, b) => a.map((v, i) => v - b[i]);
const off = (d, a) => { const t = dot(d, a); return Math.sqrt(Math.max(dot(d, d) - t * t, 0)); };      // distance from a line
const ends = (parts, b) => parts[b.part].con.map(c => { const m = b.pose, t = v => [0, 1, 2].map(r => m[4 * r] * v[0] + m[4 * r + 1] * v[1] + m[4 * r + 2] * v[2]); return { c, a: t(c.slice(7, 10)), p: t(c.slice(4, 7)).map((v, r) => v + m[4 * r + 3]) }; });

export class Joints {
  constructor(parts, bricks) { this.parts = parts; this.bricks = bricks.map(b => ({ ...b, at: [b.pose[3], b.pose[7], b.pose[11]], r: parts[b.part].solid.r, ends: ends(parts, b) })); }
  // The points where a brick holds on to brick b: [{ kind, p, a, id }], id naming the point of b
  meet(x, b) {
    if (Math.hypot(...minus(x.at, b.at)) > x.r + b.r + 12) return []; const out = [];
    for (const e of x.ends) b.ends.forEach((f, n) => {
      if (!into(e.c, f.c) && !into(f.c, e.c)) return; const d = minus(e.p, f.p), kind = e.c[0] === 'hole' ? 'stud' : e.c[0], turn = dot(e.a, f.a);
      if (kind === 'stud' ? turn > .95 && dot(d, d) < 9 : kind === 'axle' ? Math.abs(turn) > .98 && off(d, f.a) < 2 && Math.abs(dot(d, f.a)) < Math.max(e.c[3], 4) + Math.max(f.c[3], 4) - 1 : kind === 'hinge' ? Math.abs(turn) > .98 && dot(d, d) < 9 : dot(d, d) < 9) out.push({ kind, p: f.p, a: f.a, id: b.key + ':' + n });
    }); return out;
  }
  // Bricks that are connected to the rest only through the ones in `held` (a set of keys)
  hanging(held) {
    const rest = this.bricks.filter(b => !held.has(b.key)), mine = this.bricks.filter(b => held.has(b.key)), left = new Set(rest), groups = [];
    while (left.size) { const g = [left.values().next().value]; left.delete(g[0]); for (const a of g) for (const b of left) if (this.meet(a, b).length) { left.delete(b); g.push(b); } groups.push(g); }
    groups.sort((a, b) => b.length - a.length); return groups.slice(1).filter(g => g.some(b => mine.some(m => this.meet(m, b).length))).flat();
  }
  // Where these pieces hold on to the bricks here
  grips(pieces) { const L = pieces.map(b => ({ ...b, at: [b.pose[3], b.pose[7], b.pose[11]], r: this.parts[b.part].solid.r, ends: ends(this.parts, b) })); return L.flatMap(x => this.bricks.flatMap(b => this.meet(x, b))); }
}
// The lines that pieces with these grips can turn about without letting go: [{ p, a }]
export function axes(grips) {
  if (!grips.length || grips.some(g => g.kind === 'fixed')) return []; const line = grips.find(g => g.kind !== 'ball'), p = (line ?? grips[0]).p;
  if (line) return grips.every(g => off(minus(g.p, p), line.a) < 1.5 && (g.kind === 'ball' || Math.abs(dot(g.a, line.a)) > .98)) ? [{ p, a: line.a }] : [];
  const far = grips.find(g => Math.hypot(...minus(g.p, p)) > 3); if (!far) return [[0, 1, 0], [1, 0, 0], [0, 0, 1]].map(a => ({ p, a }));
  const d = minus(far.p, p), n = Math.hypot(...d), a = d.map(v => v / n); return grips.every(g => off(minus(g.p, p), a) < 1.5) ? [{ p, a }] : [];
}
// A pose turned about a line, in degrees
export function swing(pose, { p, a: [x, y, z] }, deg) {
  const t = deg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t), v = 1 - c, R = [c + x * x * v, x * y * v - z * s, x * z * v + y * s, 0, y * x * v + z * s, c + y * y * v, y * z * v - x * s, 0, z * x * v - y * s, z * y * v + x * s, c + z * z * v, 0];
  for (let r = 0; r < 3; r++) R[4 * r + 3] = p[r] - R[4 * r] * p[0] - R[4 * r + 1] * p[1] - R[4 * r + 2] * p[2]; return mul(R, pose);
}

// Pulls the new pieces of a step apart along the way they attach, without turning them: key -> { by: [dx, dy, dz], group }, for display only.
// bricks: the build. loose(b): is it new? body(b): bricks with the same body stay together. down: the direction of gravity in the model.
export function pullApart(parts, bricks, loose, body, down) {
  const net = new Joints(parts, bricks), all = net.bricks, still = all.filter(b => !loose(b)), out = new Map(), bodies = new Map(); for (const b of all) if (loose(b)) { const id = body(b); bodies.set(id, [...(bodies.get(id) ?? []), b]); }
  const mid = b => { const [p, q] = parts[b.part].box, m = b.pose, c = p.map((v, i) => (v + q[i]) / 2); return [0, 1, 2].map(r => m[4 * r] * c[0] + m[4 * r + 1] * c[1] + m[4 * r + 2] * c[2] + m[4 * r + 3]); };
  const reach = (b, a) => { const [p, q] = parts[b.part].box, m = b.pose, v = [0, 1, 2].map(j => a[0] * m[j] + a[1] * m[4 + j] + a[2] * m[8 + j]), c = dot(mid(b), a), h = v.reduce((n, x, j) => n + Math.abs(x) * (q[j] - p[j]) / 2, 0); return [c - h, c + h]; };
  const span = (g, a) => g.map(b => reach(b, a)).reduce((x, y) => [Math.min(x[0], y[0]), Math.max(x[1], y[1])]), joint = (g, h) => g.flatMap(x => h.flatMap(y => net.meet(x, y))), mean = l => [0, 1, 2].map(i => l.reduce((n, p) => n + p[i], 0) / l.length);
  const B = [...bodies.values()].map(g => ({ g, base: still.filter(b => g.some(x => net.meet(x, b).length)) })), left = new Set(B);
  while (left.size) {
    const first = left.values().next().value, group = [first], links = []; left.delete(first); for (const x of group) for (const y of left) { const l = joint(x.g, y.g); if (l.length) { left.delete(y); group.push(y); } }
    for (const [i, x] of group.entries()) { links.push(...joint(x.g, x.base)); for (const y of group.slice(i + 1)) links.push(...joint(x.g, y.g)); }
    // the direction most of the connections share; towards the outside of what is already there
    const kinds = []; for (const l of links) { const k = kinds.find(k => Math.abs(dot(k.a, l.a)) > .97); if (k) k.n++; else kinds.push({ a: l.a, n: 1 }); } let a = kinds.sort((x, y) => y.n - x.n)[0]?.a ?? down.map(v => -v);
    const base = [...new Set(group.flatMap(x => x.base))], from = base.length ? mean(base.map(mid)) : null, own = mean(group.flatMap(x => x.g.map(mid))), way = from ? dot(minus(own, from), a) : -dot(a, down); if (way < 0 || Math.abs(way) < .5 && dot(a, down) > .5) a = a.map(v => -v);
    const e = [0, 1, 2].map(i => +(i === a.reduce((n, v, i) => Math.abs(v) < Math.abs(a[n]) ? i : n, 0))), t = e.map((v, i) => v - dot(e, a) * a[i]), n = Math.hypot(...t), u = t.map(v => v / n), w = [a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]];
    const box = g => [u, w].map(d => span(g, d)), over = (p, q) => p.every((s, i) => s[0] < q[i][1] - 2 && q[i][0] < s[1] - 2), placed = base.map(b => ({ box: box([b]), end: reach(b, a)[1] }));
    for (const x of group) { x.at = span(x.g, a); x.c = (x.at[0] + x.at[1]) / 2; }
    for (const x of group.sort((x, y) => x.c - y.c)) {
      const q = box(x.g), gap = 12 + Math.min(...q.map(s => (s[1] - s[0]) * .3), 24), move = Math.max(0, ...placed.filter(p => over(p.box, q)).map(p => p.end + gap - x.at[0])); placed.push({ box: q, end: x.at[1] + move }); for (const b of x.g) out.set(b.key, { by: a.map(v => v * move), group });
    }
  }
  return out;
}
