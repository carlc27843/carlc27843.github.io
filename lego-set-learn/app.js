import { loadSet, mul, inverse, near } from './data.js?v=17';
import { Renderer } from './render.js?v=17';
import { Solver, LENS } from './solver.js?v=17';
import { Again } from './again.js?v=17';
import { Joints, axes, swing, pullApart } from './joints.js?v=17';
import { Book, saved, save, sha256 } from './book.js?v=17';

const $ = id => document.getElementById(id);
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (k.startsWith('on')) e[k] = v; else if (k === 'class') e.className = v; else if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v);
  e.append(...kids.flat().filter(x => x != null && x !== false)); return e;
}
const say = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const level = p => p == null ? 'none' : p >= 0.85 ? 'sure' : p >= 0.6 ? 'check' : 'bad';
const rating = { sure: 'High confidence', check: 'Medium confidence', bad: 'Low confidence', none: 'Not rated' };
const word = { sure: 'Sure', check: 'Check this', bad: 'Probably wrong', none: 'Not rated' };

let index, gpu, core, S = null, k = 0, sel = null, mode = 'step', spot = null, showMain = false, look = 0, cam = null, atHome = true, book = null, job = 0, again = null;
let edits = null;            // { bricks: {inst: {...}}, added: [...], reads: {...}, ok: {...}, notes: {...} }
// A step as shown: solved again after a correction, or as recorded. Entries that were solved again say which corrections are in them.
const at = i => again?.step(i) ?? { s: S.run.steps[i], inst: S.run.inst, poses: S.run.poses };
const step = () => at(k).s;
// Booklets with several models count from 1001, 2001 and so on for the later ones.
const named = no => no > 1000 ? `${no % 1000} of model ${Math.floor(no / 1000) + 1}` : `${no}`;
const color = c => S.run.colors[c]?.name ?? `colour ${c}`;
const title = part => S.parts[part].name;
// Fixes made on earlier results of this set, as they were kept.
function earlier() {
  const out = []; try { for (let i = 0; i < localStorage.length; i++) { const n = localStorage.key(i), own = 'fixes-' + S.run.set; if (n === drawer() || n !== own && !n.startsWith(own + '-')) continue; const edits = JSON.parse(localStorage.getItem(n)); if (['bricks', 'added', 'reads', 'notes'].some(k => Object.keys(edits[k] ?? {}).length)) out.push({ run: n.slice(own.length + 1) || null, edits }); } } catch {} return out;
}
// Fixes belong to one run of the solver: brick numbers differ in the next one.
const drawer = () => 'fixes-' + S.run.set + (S.run.id ? '-' + S.run.id : '');
const keep = () => { try { localStorage.setItem(drawer(), JSON.stringify(edits)); } catch {} count(); if (again?.update(solverFixes())) { if (book) again.start(); else again.stop(); } };
const blank = () => ({ bricks: {}, added: [], reads: {}, ok: {}, notes: {} });

// ---- The model at a step, with the person's corrections applied ----
const poseAt = (i, inst) => { const s = S.run.steps[i], f = L => L?.find(x => x[0] === inst), x = f(s.parts) ?? f(s.main); return x && S.run.poses[x[1]]; };
// A pose set at step `from` moves along when the section it belongs to is attached elsewhere.
const carry = (pose, inst, from, to) => { const a = poseAt(from, inst), b = poseAt(to, inst); return a && b && !near(a, b, 0.01) ? mul(mul(b, inverse(a)), pose) : pose; };
function bricks(i = k, main = showMain) {
  const a = at(i), s = a.s, N = S.run.inst.length, list = main && s.main ? s.main : s.parts, fresh = new Set(s.new), out = [], done = (id, now) => a.fixes?.[id] === now?.json;
  for (const [inst, p] of list) {
    const key = inst < N ? String(inst) : a.ids[inst - N], add = inst < N ? null : edits.added.find(x => x.id === key), e = add ?? edits.bricks[key]; if (e?.removed) continue;
    let [part, col] = a.inst[inst], pose = a.poses[p];
    if (e && !done(add ? key : 'b' + key, again?.fixes.find(f => f.id === (add ? key : 'b' + key)))) { if (e.part) [part, col] = [e.part, e.color]; if (e.pose) pose = add ? e.pose : carry(e.pose, inst, e.step, i); }
    out.push({ key, part: S.index[part], color: col, pose, fresh: fresh.has(inst), conf: add ? null : confOf(inst, i), fixed: !!e && !e.kept, added: !!add });
  }
  for (const x of edits.added) if (x.step <= i && !(a.fixes && x.id in a.fixes) && (x.anchor == null || list.some(y => y[0] === x.anchor)))
    out.push({ key: x.id, part: S.index[x.part], color: x.color, pose: x.anchor == null ? x.pose : carry(x.pose, x.anchor, x.step, i), fresh: x.step === i, conf: null, fixed: true, added: true });
  return out;
}
const addedAt = inst => S.run.steps.findIndex((_, i) => at(i).s.new.includes(inst));
function confOf(inst, i) { const s = at(i).s; if (s.conf?.[inst] != null) return s.conf[inst]; const j = S.born[inst]; return j == null ? null : again?.step(j) ? again.step(j).s.conf[inst] ?? null : S.first[inst]; }
const find = key => bricks().find(b => b.key === key);
function stepScore(i) { const s = at(i).s, c = s.new.map(n => s.conf?.[n]).filter(x => x != null); return c.length ? c.reduce((a, b) => a + b, 0) / c.length : null; }
const doubtful = i => at(i).s.new.filter(n => (at(i).s.conf?.[n] ?? 1) < 0.6 && !edits.bricks[n]).length;

// ---- Model view ----
const canvas = $('view');
let dirty = false; const redraw = () => { if (!dirty) { dirty = true; requestAnimationFrame(() => { dirty = false; paint(); }); } };
function paint() {
  if (!gpu || !S) return;
  const d = Math.min(devicePixelRatio || 1, 3), w = Math.round(canvas.clientWidth * d), ht = Math.round(canvas.clientHeight * d); if (!w || !ht) return;
  if (canvas.width !== w || canvas.height !== ht) { canvas.width = w; canvas.height = ht; if (atHome) home(); }
  if (!cam) home();
  const now = current(), layers = look === 1 && through(), list = shown().map(b => ({ ...b, ...style(b, now(b)), layer: layers ? now(b) ? 1 : 2 : 0 }));
  gpu.draw(canvas, list, { R: cam.R, s: cam.s * d, x: cam.x * d, y: cam.y * d, cx: cam.cx * d, cy: cam.cy * d, z0: cam.z0, lens: cam.lens }, 1.15 * d);
}
// How bricks from earlier steps are drawn. See-through shows this step's bricks through them.
const LOOKS = ['faded', 'see-through', 'hidden', 'solid'];
// The bricks a step is about: its new ones, or the section that it attaches.
function current() {
  const s = step(), p = k ? at(k - 1).s : null, joins = p?.main && !s.main ? new Set(p.parts.map(x => String(x[0]))) : null, f = b => b.fresh || b.moving || b.key === sel || !!joins?.has(b.key);
  f.section = joins; return f;
}
const through = () => !showMain && (look === 1 || look === 2) && bricks().some(current());
function shown() {
  let list = placed(); if (!spot && away.size) list = list.filter(b => !away.has(b.key)); if (!spot && apart.t > 0) list = pulled(list, apart.t); return look === 2 && through() ? list.filter(current()) : list;
}
// ---- Pulled apart: this step's pieces slide out along the way they attach. Only what is drawn changes, never a position or a fix. ----
const apart = { on: false, t: 0, id: '', by: new Map() }, away = new Set();      // away: bricks hidden to see what is behind them
function pulled(list, t = 1) {
  const all = bricks(), id = k + '|' + showMain + '|' + all.map(b => b.key + ':' + [0, 1, 4, 3, 7, 11].map(i => b.pose[i].toFixed(1))).join();
  if (id !== apart.id) { const now = current(); apart.id = id; apart.by = pullApart(S.parts, all, b => b.fresh || now.section?.has(b.key), b => b.fresh ? b.key : 'section', cam?.down ?? [0, 1, 0]); }
  return list.map(b => { const d = apart.by.get(b.key)?.by; return d ? { ...b, pose: b.pose.map((v, i) => i % 4 === 3 ? v + d[(i - 3) / 4] * t : v) } : b; });
}
function setApart(on) {
  apart.on = on; const from = apart.t, t0 = performance.now(), old = cam; home(); const goal = cam; score();
  const move = () => { if (apart.on !== on || cam !== goal) return; const t = Math.min((performance.now() - t0) / 350, 1), e = t * t * (3 - 2 * t); apart.t = from + ((on ? 1 : 0) - from) * e; redraw(); if (t < 1) requestAnimationFrame(move); }; requestAnimationFrame(move);
}
// What the pulled-apart view is about: the selected brick with what it attaches to, or everything that is drawn.
function subject() {
  const l = pulled(bricks()), mine = apart.by.get(sel)?.group; return mine ? l.filter(b => apart.by.get(b.key)?.group === mine) : look === 2 && through() ? l.filter(current()) : l;
}
// Makes room for pieces that were pulled out of the picture. With a brick selected, what it is attached to fills the view.
function frame() {
  const w = canvas.clientWidth, ht = canvas.clientHeight, C = camEye(), box = [52, 40, w - 52, ht - 50]; let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const b of subject()) for (let c = 0; c < 8; c++) { const p = [0, 1, 2].map(j => S.parts[b.part].box[c >> j & 1][j]), m = b.pose, e = see(C, [0, 1, 2].map(r => m[4 * r] * p[0] + m[4 * r + 1] * p[1] + m[4 * r + 2] * p[2] + m[4 * r + 3])), x = e[0] * cam.s + cam.x, y = e[1] * cam.s + cam.y; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 < x0) return; const f = Math.min((box[2] - box[0]) / (x1 - x0), (box[3] - box[1]) / (y1 - y0), 5 / cam.s), x = (x0 + x1) / 2, y = (y0 + y1) / 2; zoom(cam, x, y, f, 0.05, 40); pan((box[0] + box[2]) / 2 - x, (box[1] + box[3]) / 2 - y);
}
const showAll = () => { away.clear(); score(); redraw(); };
function placed() {
  return spot?.pose ? [...bricks().filter(b => !held(b.key)), ...pieces(spot.pose).map(b => ({ ...b, fresh: true, moving: true }))] : bricks();
}
function style(b, now) {
  if (b.key === sel || b.moving || sel && !spot && !apart.on && unit(sel).includes(b.key)) return { line: [0.03, 0.4, 0.95], width: apart.on && !spot ? 1.3 : 2.6 };
  const old = look !== 3 && !now && !showMain, l = b.fresh && !b.fixed ? level(b.conf) : 'sure';
  if ((apart.on || away.size) && !spot && now) return {};      // plain lines: this view is for looking at the shapes
  if (l === 'bad') return { line: [0.85, 0.12, 0.08], width: 2.2 };
  if (l === 'check') return { line: [0.9, 0.5, 0], width: 1.9 };
  return { fade: old ? look === 1 ? 0.75 : 0.62 : 0 };
}
// The booklet's own angle, fitted to the pane.
function home() {
  const w = canvas.clientWidth, ht = canvas.clientHeight, v = !showMain && step().view, top = 38, foot = 48; if (!w || !ht) return;
  if (v) { const g = Math.min((w - 16) / v.W, (ht - top - foot) / v.H), x = (w - v.W * g) / 2, y = top + (ht - top - foot - v.H * g) / 2; cam = { R: [...v.R], s: v.s * g, x: x + v.ox * g, y: y + v.oy * g, cx: x + v.W * g / 2, cy: y + v.H * g / 2, z0: v.z0 ?? 0, lens: v.z0 == null ? 0 : LENS, box: [x, y, v.W * g, v.H * g] }; }
  else {
    const R = step().view?.R ?? S.run.steps.find(s => s.view)?.view.R ?? [0.81915, 0, -0.57358, -0.32899, 0.81915, -0.46985, 0.46985, 0.57358, 0.67101]; let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (const b of bricks()) { const m = b.pose, x = R[0] * m[3] + R[1] * m[7] + R[2] * m[11], y = R[3] * m[3] + R[4] * m[7] + R[5] * m[11]; x0 = Math.min(x0, x - 30); x1 = Math.max(x1, x + 30); y0 = Math.min(y0, y - 30); y1 = Math.max(y1, y + 30); }
    if (x1 < x0) { x0 = y0 = -40; x1 = y1 = 40; }
    const s = Math.min((w - 16) / (x1 - x0), (ht - top - foot) / (y1 - y0), 5); cam = { R: [...R], s, x: w / 2 - s * (x0 + x1) / 2, y: top + (ht - top - foot) / 2 - s * (y0 + y1) / 2, cx: w / 2, cy: ht / 2, z0: 0, lens: 0 };
  }
  cam.down = downAxis(cam.R); turning++; atHome = true; if (apart.on && !spot) { frame(); atHome = false; } compass();
}
const eye = (R, p) => [0, 1, 2].map(r => R[3 * r] * p[0] + R[3 * r + 1] * p[1] + R[3 * r + 2] * p[2]);
// A view as the taps need it: rotation, camera, and the middle of the picture in LDraw units. see() gives where a point appears, and its depth.
const viewEye = v => ({ R: v.R, lens: v.z0 == null ? 0 : LENS, z0: v.z0 ?? 0, u: (v.W / 2 - v.ox) / v.s, v: (v.H / 2 - v.oy) / v.s });
const camEye = () => ({ through: through(), R: cam.R, lens: cam.lens, z0: cam.z0, u: (cam.cx - cam.x) / cam.s, v: (cam.cy - cam.y) / cam.s });
const shrink = (C, z) => C.lens ? C.lens / (C.lens + z - C.z0) : 1;
const see = (C, p) => { const e = eye(C.R, p), g = shrink(C, e[2]); return [C.u + (e[0] - C.u) * g, C.v + (e[1] - C.v) * g, e[2]]; };
const middle = () => { const b = bricks(), n = b.length || 1; return [3, 7, 11].map(i => b.reduce((a, x) => a + x.pose[i], 0) / n); };
// The model stands upright: a turn is about its own vertical axis, a tilt goes from straight below (-90°) to straight above (90°), and there is no roll.
const downAxis = R => { const j = [0, 1, 2].reduce((a, j) => Math.abs(R[3 + j]) > Math.abs(R[3 + a]) ? j : a, 0); return [0, 1, 2].map(i => i === j ? Math.sign(R[3 + j]) : 0); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const tilt = () => { const { R, down: d } = cam, f = r => R[r] * d[0] + R[r + 1] * d[1] + R[r + 2] * d[2]; return Math.max(-Math.PI / 2, Math.min(Math.PI / 2, Math.atan2(f(6), f(3)))); };
function lookAt(yaw, pitch, c) {      // turned by yaw from now, at this tilt, with point c staying where it is on the screen
  const a = eye(cam.R, c), d = cam.down, px = see(camEye(), c), n = Math.hypot(...cross(cam.R.slice(0, 3), d)), f0 = cross(cam.R.slice(0, 3), d).map(v => v / n), r0 = cross(d, f0), f = f0.map((v, i) => v * Math.cos(yaw) + r0[i] * Math.sin(yaw)), C = Math.cos(pitch), N = Math.sin(pitch);
  cam.R = [...cross(d, f), ...d.map((v, i) => v * C - f[i] * N), ...f.map((v, i) => v * C + d[i] * N)]; cam.z0 += eye(cam.R, c)[2] - a[2];
  const q = see(camEye(), c); pan((px[0] - q[0]) * cam.s, (px[1] - q[1]) * cam.s); atHome = false; compass(); redraw();
}
const pan = (x, y) => { cam.x += x; cam.y += y; cam.cx += x; cam.cy += y; };
// What the view turns about: the brick being looked at, or the middle of the build.
const pivot = () => { if (spot?.pose) return centre(spot.pose); if (apart.on && !spot) { const l = subject().map(b => centre(b.pose, S.parts[b.part].box)); if (l.length) return [0, 1, 2].map(i => l.reduce((n, p) => n + p[i], 0) / l.length); } const b = sel && find(sel); return b ? centre(b.pose, S.parts[b.part].box) : middle(); };
let turning = 0;
function orbit(dx, dy) { turning++; lookAt(dx * 0.009, Math.max(-Math.PI / 2, Math.min(Math.PI / 2, tilt() + dy * 0.009)), pivot()); }
// A quarter turn, the way a swipe in that direction goes. Straight above and straight below are the ends of the tilt.
function quarter(dx, dy) {
  if (!cam) return; const last = quarter.to?.job === turning ? quarter.to : null, job = ++turning, c = pivot(), p0 = tilt(), p1 = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, (last?.pitch ?? p0) + dy * Math.PI / 2)), yaw = dx * Math.PI / 2 + (last?.left ?? 0), to = quarter.to = { job, pitch: p1, left: yaw }, mine = cam, t0 = performance.now(); let done = 0;
  const move = () => { if (job !== turning || cam !== mine) return; const t = Math.min((performance.now() - t0) / 240, 1), e = t * t * (3 - 2 * t); lookAt(yaw * e - done, p0 + (p1 - p0) * e, c); done = yaw * e; to.left = yaw - done; if (t < 1) requestAnimationFrame(move); else quarter.to = null; }; requestAnimationFrame(move);
}
const compass = () => { if (!cam) return; const p = tilt(); $('tiltDown').disabled = p > Math.PI / 2 - 0.01; $('tiltUp').disabled = p < 0.01 - Math.PI / 2; };
function zoom(o, x, y, f, min, max) { f = Math.min(Math.max(f, min / o.s), max / o.s); o.x = x - (x - o.x) * f; o.y = y - (y - o.y) * f; o.s *= f; if (o.cx != null) { o.cx = x - (x - o.cx) * f; o.cy = y - (y - o.cy) * f; } }
// One finger turns or slides, two fingers zoom and slide, a tap picks.
function touch(el, { one, two, tap, grab, drag }) {
  const P = new Map(); let moved = 0, many = false, held = false; const at = e => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  el.addEventListener('pointerdown', e => { if (e.target.closest('button, a, label, .card')) return; el.setPointerCapture(e.pointerId); if (!P.size) { moved = 0; many = false; held = !!grab?.(...at(e)); } P.set(e.pointerId, at(e)); if (P.size > 1) many = true; });
  el.addEventListener('pointermove', e => {
    const a = P.get(e.pointerId); if (!a) return; const b = at(e);
    if (P.size === 1) { moved += Math.hypot(b[0] - a[0], b[1] - a[1]); if (moved > 6) held ? drag(...b) : one(b[0] - a[0], b[1] - a[1]); }
    else if (P.size === 2) { const o = [...P].find(([i]) => i !== e.pointerId)[1], d0 = Math.hypot(a[0] - o[0], a[1] - o[1]), d1 = Math.hypot(b[0] - o[0], b[1] - o[1]); two((b[0] - a[0]) / 2, (b[1] - a[1]) / 2, (b[0] + o[0]) / 2, (b[1] + o[1]) / 2, d0 > 5 ? d1 / d0 : 1); }
    P.set(e.pointerId, b);
  });
  const up = e => { const a = P.get(e.pointerId); if (!a) return; P.delete(e.pointerId); if (!P.size && !many && moved <= 6 && e.type === 'pointerup') tap?.(...a); };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  el.addEventListener('wheel', e => { e.preventDefault(); const [x, y] = at(e); two(0, 0, x, y, Math.exp(-e.deltaY * 0.002)); }, { passive: false });
}
function pick(x, y) {
  const hit = list => cast((x - cam.x) / cam.s, (y - cam.y) / cam.s, camEye(), list)?.key ?? null, list = shown(); return (through() ? hit(list.filter(current())) : null) ?? hit(list);
}
// The nearest brick under a point of a view, and where it is hit in model space. u, v are view coordinates in LDraw units.
function cast(u, v0, C, list) {
  const o = [u, v0], R = C.R, body = S.body; let best = null, bz = 1e9;
  for (const b of list) {
    const c = eye(R, [b.pose[3], b.pose[7], b.pose[11]]), p = S.parts[b.part], f = see(C, [b.pose[3], b.pose[7], b.pose[11]]); if (Math.hypot(f[0] - o[0], f[1] - o[1]) > p.solid.r * 1.1 + 2) continue;
    const A = []; for (let r = 0; r < 3; r++) for (let j = 0; j < 3; j++) A.push(R[3 * r] * b.pose[j] + R[3 * r + 1] * b.pose[4 + j] + R[3 * r + 2] * b.pose[8 + j]);
    const v = new Int16Array(body, p.tri[0], p.tri[1] * 6);
    for (let i = 0; i < v.length; i += 18) {
      const q = [0, 6, 12].map(d => [0, 1, 2].map(r => (A[3 * r] * v[i + d] + A[3 * r + 1] * v[i + d + 1] + A[3 * r + 2] * v[i + d + 2]) * 0.05 + c[r])); if (C.lens) for (const p of q) { const g = shrink(C, p[2]); p[0] = C.u + (p[0] - C.u) * g; p[1] = C.v + (p[1] - C.v) * g; }
      const D = (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (q[1][1] - q[0][1]); if (Math.abs(D) < 1e-6) continue;
      const w1 = ((o[0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (o[1] - q[0][1])) / D, w2 = ((q[1][0] - q[0][0]) * (o[1] - q[0][1]) - (o[0] - q[0][0]) * (q[1][1] - q[0][1])) / D;
      if (w1 < 0 || w2 < 0 || w1 + w2 > 1) continue; const z = q[0][2] + w1 * (q[1][2] - q[0][2]) + w2 * (q[2][2] - q[0][2]); if (z < bz) { bz = z; best = b.key; }
    }
  }
  if (!best) return null; const g = shrink(C, bz), x = C.u + (u - C.u) / g, y = C.v + (v0 - C.v) / g; return { key: best, point: [0, 1, 2].map(j => R[j] * x + R[3 + j] * y + R[6 + j] * bz) };
}

// ---- Page view ----
const sheet = $('sheet'); let paper = null, pageJob = 0;
const lay = () => { if (paper) { sheet.style.width = paper.w * paper.s + 'px'; sheet.style.height = paper.h * paper.s + 'px'; sheet.style.transform = `translate(${paper.x}px, ${paper.y}px)`; for (const i of sheet.querySelectorAll('i')) { const b = i.box; Object.assign(i.style, { left: b[0] * paper.s - 3 + 'px', top: b[1] * paper.s - 3 + 'px', width: (b[2] - b[0]) * paper.s + 6 + 'px', height: (b[3] - b[1]) * paper.s + 6 + 'px' }); } } };
// The part of the page that belongs to this step.
function focusBox(i, w, ht) {
  const s = step(), L = [...(s.view?.page === i ? [s.view.bbox] : []), ...(s.page === i ? [s.at, ...s.reads.map(r => r.panel)] : []), ...s.pics.filter(p => p[0] === i).map(p => p[1]), ...s.boxes.filter(b => b.page === i).map(b => b.box)];
  if (!L.length) return [0, 0, w, ht]; const f = (j, g) => g(...L.map(b => b[j])); return [Math.max(f(0, Math.min) - 8, 0), Math.max(f(1, Math.min) - 8, 0), Math.min(f(2, Math.max) + 8, w), Math.min(f(3, Math.max) + 8, ht)];
}
async function showPage() {
  const mine = ++pageJob; $('open').hidden = !!book; sheet.hidden = !book; if (!book) return;
  const w = $('page').clientWidth, ht = $('page').clientHeight, i = step().view?.page ?? step().page; if (!w) return;
  const c = await book.page(i, Math.min(w * Math.min(devicePixelRatio || 1, 3) * 2, 2400)); if (mine !== pageJob) return;
  const pw = c.points, ph = c.points * c.height / c.width, fit = Math.min(w / pw, ht / ph), box = focusBox(i, pw, ph), s = Math.min(w / (box[2] - box[0]), ht / (box[3] - box[1])); paper = { page: i, w: pw, h: ph, s, x: w / 2 - s * (box[0] + box[2]) / 2, y: ht / 2 - s * (box[1] + box[3]) / 2, fit };
  sheet.replaceChildren(c); mark();
}
function mark(focus = null) {
  if (!paper) return; sheet.querySelectorAll('i').forEach(i => i.remove()); const s = step(), add = (b, c = '') => { const i = h('i', { class: c }); i.box = b; sheet.append(i); };
  if (s.view?.page === paper.page) add(s.view.bbox); const panels = new Set(s.page === paper.page ? s.reads.map(r => r.panel.join()) : []); for (const p of panels) add(p.split(',').map(Number));
  if (focus && s.page === paper.page) add(focus, 'piece'); lay();
}
touch($('page'), {
  one: (dx, dy) => { if (paper) { paper.x += dx; paper.y += dy; lay(); } },
  two: (dx, dy, x, y, f) => { if (paper) { paper.x += dx; paper.y += dy; zoom(paper, x, y, f, paper.fit * 0.8, paper.fit * 8); lay(); } },
  tap: (x, y) => { const v = step().view; if (!paper || !spot || spot.busy) return; if (!v || v.page !== paper.page || showMain) { spot.tip = 'Tap the model instead: I have no matching picture on this page.'; panel(); return; }
    const g = v.W / (v.bbox[2] - v.bbox[0]), px = ((x - paper.x) / paper.s - v.bbox[0]) * g, py = ((y - paper.y) / paper.s - v.bbox[1]) * g; dropAt((px - v.ox) / v.s, (py - v.oy) / v.s, viewEye(v), false, 400); },
});
touch($('model'), {
  one: (dx, dy) => cam && orbit(dx, dy),
  two: (dx, dy, x, y, f) => { if (cam) { cam.x += dx; cam.y += dy; cam.cx += dx; cam.cy += dy; zoom(cam, x, y, f, 0.1, 40); atHome = false; redraw(); } },
  grab: (x, y) => { if (!cam || !spot || spot.busy || !spot.pose || !held(pick(x, y))) return false; const c = see(camEye(), centre(spot.pose)); spot.hold = [c[0] * cam.s + cam.x - x, c[1] * cam.s + cam.y - y]; return true; },
  drag: (x, y) => { if (!spot) return; const h_ = spot.hold; dropAt((x + h_[0] - cam.x) / cam.s, (y + h_[1] - cam.y) / cam.s, camEye(), true); },
  tap: (x, y) => { if (!cam) return; if (spot) { if (!spot.busy) dropAt((x - cam.x) / cam.s, (y - cam.y) / cam.s, camEye()); return; } sel = pick(x, y); mode = sel ? 'brick' : 'step'; panel(); redraw(); },
});

// ---- Checking spots against the page (C++ core) ----
async function ready() {        // puts this step's picture into the solver; false if it cannot be used here
  const v = step().view; if (!core || !book || !v || v.arrows || showMain) return false;
  if (core.view !== v) { const c = core, pic = await book.picture(v); if (step().view !== v || core !== c) return false; core.setPicture(pic, v); core.view = v; } return true;
}
// What is being moved: one brick, or a ready-made sub-build that keeps its shape. `mates` hold their place relative to the brick that was tapped.
const held = key => key === spot.key || spot.mates.some(m => m.key === key);
const others = () => spot.rest ??= bricks().filter(b => !held(b.key));
const pieces = pose => [{ key: spot.key, part: S.index[spot.part], color: spot.color, pose }, ...spot.mates.map(m => ({ key: m.key, part: m.part, color: m.color, pose: mul(pose, m.rel) }))];
const clash = pose => pieces(pose).some(b => core.clashes(b.part, b.pose));      // with the model set to others()
const gained = (pose, left) => pieces(pose).reduce((n, b) => n + core.explained(b.part, b.color, b.pose, left) - (1 - left), 1 - left);
function fitOf(pose) { core.setModel([...others(), ...pieces(pose)]); return 1 - core.unexplained(); }
// The bricks that a step treats as one ready-made piece together with this one: the result of a sub-instruction.
function unit(key, i = k) {
  const s = S.run.steps[i]; if (!/^\d+$/.test(key) || showMain) return [];
  for (const [a, n] of s.units ?? []) if (n > 1) { const l = s.parts.slice(a, a + n).map(x => String(x[0])); if (l.includes(key)) return l; } return [];
}
function measure() {       // the box around everything that is being moved
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (const b of pieces([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])) for (let c = 0; c < 8; c++) { const v = S.parts[b.part].box, p = [0, 1, 2].map(j => v[c >> j & 1][j]); for (let r = 0; r < 3; r++) { const x = b.pose[4 * r] * p[0] + b.pose[4 * r + 1] * p[1] + b.pose[4 * r + 2] * p[2] + b.pose[4 * r + 3]; lo[r] = Math.min(lo[r], x); hi[r] = Math.max(hi[r], x); } } spot.box = [lo, hi];
}
async function startSpot(key, part, col, pose, why, whole = why === 'spot') {
  const mine = ++job, group = why === 'spot' ? unit(key) : [], back = pose && inverse(pose); spot = { key, part, color: col, pose, why, list: [], at: -1, from: pose, busy: true, group: group.length, whole, mates: [] };
  if (whole && group.length) spot.mates = bricks().filter(b => b.key !== key && group.includes(b.key)).map(b => ({ key: b.key, part: b.part, color: b.color, rel: mul(back, b.pose) }));
  measure();
  sel = key; mode = 'spot'; atHome || home(); panel(); redraw();
  await new Promise(r => setTimeout(r, 30)); let list = [];
  const same = (a, b) => spot.mates.length ? near(a, b, 1.5) : S.parts[S.index[part]].sym.some(y => near(mul(a, y), b, 1.5));
  try {
    if (await ready()) {
      if (mine !== job) return;
      for (const b of [{ part: S.index[part], color: col, rel: null }, ...spot.mates]) { core.setModel(others()); for (const r of core.rank(b.part, b.color, -1, 8)) for (const q of ways(r.pose, b)) { if (!list.some(o => same(o.pose, q)) && !(spot.mates.length && clash(q))) list.push({ pose: q, fit: 0 }); } }
      if (pose) spot.fit0 = fitOf(pose); for (const r of list) r.fit = fitOf(r.pose); spot.checked = true; list.sort((a, b) => b.fit - a.fit); list = list.slice(0, 8);
    }
  } catch (e) { console.error(e); }
  if (mine !== job || !spot) return;
  if (!list.length && why !== 'piece' && !spot.mates.length) list = (step().alts?.[key] ?? []).filter(a => !a[2]).map(a => ({ pose: at(k).poses[a[1]] }));
  if (pose) list = list.filter(r => !same(r.pose, pose));
  spot.list = list; spot.busy = false; if (spot.fit == null) spot.fit = spot.fit0; if (!pose) go(0);
  if (!spot.pose) { const c = middle(); spot.pose = [1, 0, 0, c[0], 0, 1, 0, c[1] - 40, 0, 0, 1, c[2]]; } panel(); redraw();
}
function go(i) { if (!spot.list.length) return; spot.at = (i + spot.list.length) % spot.list.length; spot.pose = [...spot.list[spot.at].pose]; spot.fit = spot.list[spot.at].fit; panel(); redraw(); }
function nudge(dir) {
  const R = cam.R, u = cam.down.findIndex(v => v), sg = -cam.down[u], flat = [0, 1, 2].filter(j => j !== u), m = spot.pose = [...spot.pose], move = (j, d) => m[4 * j + 3] += d;
  if (dir === 'up' || dir === 'down') move(u, sg * (dir === 'up' ? 8 : -8));
  else if (dir === 'turn') { const [a, b] = flat; const A = m.slice(4 * a, 4 * a + 3), B = m.slice(4 * b, 4 * b + 3); for (let c = 0; c < 3; c++) { m[4 * a + c] = -B[c]; m[4 * b + c] = A[c]; } }
  else { const slope = j => [R[j], R[3 + j]], ne = flat.map(j => { const [x, y] = slope(j); return [Math.abs(x - y), j, Math.sign(x - y)]; }).sort((a, b) => b[0] - a[0])[0], o = flat.find(j => j !== ne[1]), nw = [o, Math.sign(-R[o] - R[3 + o]) || 1], amount = spot.half ? 10 : 20;
    if (dir === 'ne') move(ne[1], ne[2] * amount); if (dir === 'sw') move(ne[1], -ne[2] * amount); if (dir === 'nw') move(nw[0], nw[1] * amount); if (dir === 'se') move(nw[0], -nw[1] * amount); }
  spot.at = -1; if (spot.checked) spot.fit = fitOf(spot.pose); panel(); redraw();
}
// ---- Tap or drag to place: jump to the connecting pose nearest a point of a view ----
const centre = (m, [a, b] = spot.box) => { const c = [0, 1, 2].map(i => (a[i] + b[i]) / 2); return [0, 1, 2].map(r => m[4 * r] * c[0] + m[4 * r + 1] * c[1] + m[4 * r + 2] * c[2] + m[4 * r + 3]); };
// Poses of the tapped brick when brick b of the group (one of the mates, or the tapped one itself) sits at a pose. The core lists only one way round for a
// part that looks the same after a turn, but the rest of the sub-build turns with it, so every way counts.
function ways(pose, b) {
  if (!spot.mates.length) return [pose]; const back = b.rel && inverse(b.rel);
  return S.parts[b.part].sym.map(y => mul(pose, y)).map(q => back ? mul(q, back) : q);
}
function openPlaces() {       // all connecting poses for the brick being moved, worked out once
  if (spot.places) return spot.places; if (!core) return [];
  core.setModel(others()); const found = new Map();
  for (const m of [{ part: S.index[spot.part] }, ...spot.mates]) for (const q of core.places(m.part)) for (const pose of ways(q.pose, m)) { const id = pose.map(x => Math.round(x * 10)).join(), old = found.get(id); if (!old || old.links < q.links) found.set(id, { pose, links: q.links, c: centre(pose) }); }
  return spot.places = [...found.values()];
}
const turned = (a, b) => [0, 1, 2, 4, 5, 6, 8, 9, 10].some(i => Math.abs(a[i] - b[i]) > 0.05);
// Can any face of the brick be seen in this view, or is it buried in the rest?
function visible(part, pose, C, rest) {
  const [a, b] = S.parts[part].box, m = [0, 1, 2].map(i => (a[i] + b[i]) / 2);
  return [0, 1, 2].some(i => [a, b].some(s => { const p = [...m]; p[i] = s[i]; const e = see(C, [0, 1, 2].map(j => pose[4 * j] * p[0] + pose[4 * j + 1] * p[1] + pose[4 * j + 2] * p[2] + pose[4 * j + 3])), h_ = cast(e[0], e[1], C, rest); return !h_ || eye(C.R, h_.point)[2] > e[2] - 1; }));
}
function dropAt(u, v, C, dragging = false, trust = 150) {
  const all = openPlaces(), [lo, hi] = spot.box, half = Math.min(...[0, 1, 2].map(i => hi[i] - lo[i])) / 2;
  const rest = others(), front = C.through ? rest.filter(current()) : rest, hit = cast(u, v, C, front)?.point, now = spot.pose, L = [];
  for (const q of all) {
    const e = see(C, q.c); let d = Math.hypot(e[0] - u, e[1] - v); if (d > 70) continue;
    if (hit && !dragging) d = Math.min(d, Math.hypot(e[0] - u, e[1] - v + half * 0.8) + 4) + 0.35 * Math.max(Math.hypot(...hit.map((x, i) => x - q.c[i])) - half, 0);   // on top of what was tapped counts as well as right at it
    else d += 0.06 * Math.abs(e[2] - (dragging && now ? eye(C.R, centre(now))[2] : e[2]));
    if (now && turned(q.pose, now)) d += dragging ? 30 : spot.checked ? 5 : 14;
    L.push({ q, d: d - Math.min(q.links, 4) });
  }
  L.sort((a, b) => a.d - b.d); core?.setModel(rest); const near_ = []; for (const x of L.slice(0, 80)) { if (near_.length >= (dragging ? 1 : 10) || near_.length && x.d > near_[0].d + 45) break; if (!clash(x.q.pose) && pieces(x.q.pose).some(b => visible(b.part, b.pose, C, front))) near_.push(x); }
  if (!near_.length) { spot.tip = 'I see nothing it could attach to there.'; if (!dragging) panel(); return; }
  spot.tip = null;
  if (spot.checked) { const left = core.unexplained(); for (const x of near_) x.fit = gained(x.q.pose, left); if (!dragging) { const top = Math.max(...near_.map(x => x.fit)); for (const x of near_) x.d += (top - x.fit) * trust; near_.sort((a, b) => a.d - b.d); } }
  if (dragging) { if (now && near(near_[0].q.pose, now, 0.01)) return; spot.pose = [...near_[0].q.pose]; spot.fit = near_[0].fit; spot.at = -1; panel(); redraw(); return; }
  spot.list = near_.map(x => ({ pose: x.q.pose, fit: x.fit })); spot.tapped = true; go(0);
}
function turnSpot() {         // next way round that still connects at about the same place, or a plain quarter turn
  // Turn on the spot where the turning began: a brick, or any part of a sub-build, stays as close as possible to where it was.
  const start = spot.turning && near(spot.turning.last, spot.pose, 0.01) ? spot.turning.start : spot.pose, mid = b => centre(b.pose, S.parts[b.part].box), was = pieces(start).map(mid), all = centre(start), gap = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));
  const key = m => [0, 1, 2, 4, 5, 6, 8, 9, 10].map(i => Math.round(m[i] * 10) + 0).join(), u = cam.down.findIndex(v => v), by = new Map(); core?.setModel(others());
  // A long piece that flips on its clip or pin ends up far away, but it still sits on the same joint.
  const net = new Joints(S.parts, others()), grip = net.grips(pieces(start)), loose = axes(grip).length ? grip : grip.filter(g => g.kind !== 'stud'), joint = new Set(loose.map(g => g.id)), reach = 2 * Math.hypot(...spot.box[0].map((v, i) => spot.box[1][i] - v)), shares = q => joint.size > 0 && gap(q.c, all) < reach && net.grips(pieces(q.pose)).some(g => joint.has(g.id));
  const still = q => !spot.mates.length && S.parts[S.index[spot.part]].sym.some(y => near(mul(q, y), start));      // looks the same as the start
  for (const q of openPlaces()) { const on = shares(q); if (!on && gap(q.c, all) > 48) continue; const d = Math.min(...pieces(q.pose).map((b, i) => gap(mid(b), was[i]))) + 0.2 * gap(q.c, all), k_ = key(q.pose); if ((on || d < 32) && !still(q.pose) && (!by.has(k_) || by.get(k_).d > d)) { const hit = clash(q.pose); if (hit && !(on && loose === grip)) continue; by.set(k_, { d: hit ? d + 1000 : d, hit, pose: q.pose, flat: Math.abs(q.pose[4 * u + u]) > 0.9 }); } }
  by.set(key(start), { ...by.get(key(start)), d: 0, pose: start, flat: Math.abs(start[4 * u + u]) > 0.9 });
  const L = [...by].sort((a, b) => b[1].flat - a[1].flat || (a[0] < b[0] ? -1 : 1)), i = L.findIndex(x => x[0] === key(spot.pose)); if (L.length < 2) return nudge('turn');
  const to = L[(i + 1) % L.length][1]; spot.tip = to.hit ? 'It runs into other bricks this way round. If it sits on an arm, use it and then turn the arm.' : null; spot.pose = [...to.pose]; spot.turning = { start, last: spot.pose }; spot.at = -1; if (spot.checked) spot.fit = fitOf(spot.pose); panel(); redraw();
}
// ---- Any angle: a piece that hangs on one clip, pin, hinge, ball or stud can turn about it, and takes along what hangs on it ----
function hinge() {
  if (spot.busy || !spot.pose) return null; if (spot.hinge && near(spot.hinge.last, spot.pose, 0.01)) return spot.hinge.axes.length ? spot.hinge : null;
  const mine = pieces(spot.pose), keys = new Set(mine.map(b => b.key)), hung = new Joints(S.parts, [...others(), ...mine]).hanging(keys), off = new Set(hung.map(b => b.key)), rest = others().filter(b => !off.has(b.key));
  spot.hinge = { axes: axes(new Joints(S.parts, rest).grips(mine)), n: 0, angle: 0, base: spot.pose, last: spot.pose, hung }; return spot.hinge.axes.length ? spot.hinge : null;
}
function setAngle(deg) {
  const h_ = spot.hinge; if (h_.hung.length) { const back = inverse(spot.pose); spot.mates.push(...h_.hung.map(b => ({ key: b.key, part: b.part, color: b.color, rel: mul(back, b.pose), hung: true }))); h_.hung = []; spot.rest = spot.places = null; measure(); }
  h_.angle = (deg + 540) % 360 - 180; spot.pose = h_.last = swing(h_.base, h_.axes[h_.n], h_.angle); spot.at = -1; spot.places = null; redraw();
}
function angled(deg) { setAngle(deg); if (spot.checked) spot.fit = fitOf(spot.pose); panel(); }
function matchAngle() {      // the angle that explains the page best
  const h_ = spot.hinge; setAngle(h_.angle); const start = h_.angle, look = L => { core.setModel(others()); return L.map(d => ({ d, pose: swing(h_.base, h_.axes[h_.n], d) })).filter(x => !clash(x.pose)).map(x => ({ d: x.d, fit: fitOf(x.pose) })).sort((a, b) => b.fit - a.fit)[0]; };
  const a = look(Array.from({ length: 24 }, (_, i) => i * 15 - 180)), b = a && look([-10, -5, 0, 5, 10].map(d => a.d + d)); spot.tip = b ? null : 'It runs into other bricks at every angle.'; angled(b ? b.d : start);
}
function hingeRow() {
  const h_ = hinge(); if (!h_) return ''; const say_ = h('span', { class: 'small' }, `${h_.angle}°`), r = h('input', { type: 'range', min: -180, max: 180, step: 5, value: h_.angle, 'aria-label': 'Angle', oninput: () => { setAngle(+r.value); say_.textContent = `${h_.angle}°`; }, onchange: () => angled(+r.value) });
  return h('div', { class: 'hinge' }, h('span', { class: 'small' }, 'Angle'), btn('−', () => angled(h_.angle - 5)), r, btn('+', () => angled(h_.angle + 5)), say_, h_.axes.length > 1 ? btn('Other way', () => { const n = (h_.n + 1) % h_.axes.length; Object.assign(h_, { n, angle: 0, base: spot.pose, last: spot.pose }); panel(); }) : '', spot.checked ? btn('Match page', matchAngle) : '');
}
// A new pose for an added brick, seen at this step, kept at the step where it was added.
const setAdded = (x, pose) => { x.pose = x.anchor == null || x.step > k ? pose : carry(pose, x.anchor, k, x.step); if (x.step > k) x.step = k; };
function useSpot() {
  if (spot.why === 'spot' && near(spot.pose, spot.from, 0.01)) return cancelSpot();      // nothing changed
  const { key, part, color: c, pose } = spot;
  if (spot.why === 'missing') { const near_ = bricks().filter(b => !b.added).map(b => [Math.hypot(...[3, 7, 11].map(i => b.pose[i] - pose[i])), +b.key]).sort((a, b) => a[0] - b[0])[0]; edits.added.push({ id: key, step: k, part, color: c, pose, anchor: near_ ? near_[1] : null }); }
  else if (key[0] === 'm') { const x = edits.added.find(a => a.id === key); Object.assign(x, { part, color: c }); setAdded(x, pose); }
  else { const [p0, c0] = S.run.inst[key], e = { ...edits.bricks[key], step: k, pose }; if (part !== p0 || c !== c0) { e.part = part; e.color = c; } edits.bricks[key] = e; }
  for (const m of spot.mates) if (m.key[0] === 'm') { const x = edits.added.find(a => a.id === m.key), old = x.pose; setAdded(x, mul(pose, m.rel)); x.before = { lead: key, pose: old }; }
    else if (key[0] === 'm') edits.bricks[m.key] = { ...edits.bricks[m.key], step: k, pose: mul(pose, m.rel), lead: key, kept: undefined };
  if (edits.bricks[key]) { delete edits.bricks[key].lead; delete edits.bricks[key].kept; for (const m of spot.mates) if (m.key[0] !== 'm') edits.bricks[m.key] = { ...edits.bricks[m.key], step: k, pose: mul(pose, m.rel), lead: key, kept: undefined };
    // one brick taken out of a sub-build: the rest of it stays where it is shown, instead of being placed anew
    if (spot.why === 'spot' && !spot.whole) for (const b of others()) if (unit(key).includes(b.key) && !edits.bricks[b.key]) edits.bricks[b.key] = { step: k, pose: b.pose, lead: key, kept: true }; }
  delete edits.ok[k]; spot = null; sel = key; mode = 'brick'; keep(); panel(); redraw(); strip();
}
// Takes back the fix of a brick, and of the sub-build that was moved with it.
function undoFix(key) { const lead = edits.bricks[key]?.lead ?? key; delete edits.bricks[key]; delete edits.bricks[lead]; for (const [i, e] of Object.entries(edits.bricks)) if (e.lead === lead) delete edits.bricks[i];
  for (const x of edits.added) if (x.before?.lead === lead) { x.pose = x.before.pose; delete x.before; } }
function cancelSpot() { const missing = spot.why === 'missing'; job++; spot = null; if (missing) sel = null; mode = sel ? 'brick' : 'step'; panel(); redraw(); }

// ---- Panels ----
const btn = (text, onclick, cls = '') => h('button', { onclick, class: cls }, text);
function readScore(r) { if (!r.cands.length) return 'bad'; const [a, b] = r.cands; if (!r.sure) return 'bad'; const gap = b ? b[0] - a[0] : 99; return a[1] !== r.inv || a[0] > 45 || gap < 4 ? 'check' : 'sure'; }
const thumbs = new Map(); function thumb(part, col) { const id = part + '|' + col, c = Object.assign(document.createElement('canvas'), { width: 128, height: 128 }); if (!thumbs.has(id)) thumbs.set(id, gpu.thumb(S.index[part], col)); thumbs.get(id).then(a => c.getContext('2d').drawImage(a, 0, 0)).catch(() => {}); return c; }
function pieceCard(v, onclick, { qty, left, cls, tag } = {}) {
  return h('button', { class: 'piece', onclick }, h('div', { class: 'two' }, left, v.part && gpu ? thumb(v.part, v.color) : h('div', { class: 'none' }, 'no shape')), h('b', {}, qty ? `${qty}× ` : '', tag ? h('em', { class: cls, style: 'font-style:normal' }, tag) : ''), h('span', {}, v.name), h('span', { class: 'small' }, v.color == null ? '' : color(v.color)));
}
function panel() {
  const p = $('panel'), s = step(); score(); $('tools').hidden = mode === 'spot';
  if (mode === 'spot') {
    const moved = spot.pose && spot.from && !near(spot.pose, spot.from, 0.01), pct = x => Math.round(x * 100) + '%';
    const how = book && s.view && !showMain ? 'Tap where it goes, on the page or the model, or drag it.' : 'Tap where it goes on the model, or drag it.';
    const msg = spot.busy ? 'Looking for spots on this page…' : spot.checked && spot.fit != null ? `Explains ${pct(spot.fit)} of the picture` + (spot.fit0 != null && moved ? `, my spot explains ${pct(spot.fit0)}` : '') : s.view?.arrows ? 'This picture has arrows, so I can’t check spots here.' : !book ? 'Open the booklet to have spots checked against the page.' : '';
    p.replaceChildren(h('div', { class: 'row' }, h('h2', {}, spot.mates.some(m => !m.hung) ? `Sub-build of ${spot.mates.length + 1} bricks` : title(S.index[spot.part])), btn('Cancel', cancelSpot), h('button', { onclick: useSpot, class: 'main', disabled: !spot.pose }, 'Use this spot')),
      h('div', { class: 'tip' }, spot.tip ?? how), h('div', { class: 'small' }, msg, spot.mates.some(m => m.hung) ? `${msg ? '. ' : ''}${say(spot.mates.filter(m => m.hung).length, 'attached brick')} ${spot.mates.filter(m => m.hung).length > 1 ? 'turn' : 'turns'} with it.` : '', spot.group > 1 && !spot.busy ? [' ', h('a', { href: '#', onclick: e => { e.preventDefault(); startSpot(spot.key, spot.part, spot.color, spot.from, 'spot', !spot.whole); } }, spot.whole ? 'Move just one brick' : 'Move the whole sub-build')] : ''),
      hingeRow(), h('div', { class: 'pad' }, h('div', {}, btn('‹', () => go(spot.at < 0 ? 0 : spot.at - 1)), h('span', { class: 'small' }, spot.list.length ? spot.at < 0 ? `${say(spot.list.length, 'guess', 'guesses')}` : `${spot.tapped ? 'Nearby' : 'Guess'} ${spot.at + 1} of ${spot.list.length}` : 'No guesses'), btn('›', () => go(spot.at + 1))),
        btn('↻ Turn', turnSpot), h('button', { 'aria-pressed': String(!!spot.half), onclick: () => { spot.half = !spot.half; panel(); } }, '½ stud'), ...[['↖', 'nw'], ['↗', 'ne'], ['↙', 'sw'], ['↘', 'se'], ['▲', 'up', 'Up a plate'], ['▼', 'down', 'Down a plate']].map(([t, d, l]) => h('button', { onclick: () => nudge(d), 'aria-label': l ?? 'Move ' + d }, t))));
    if (!spot.list.length) p.querySelectorAll('.pad > div button').forEach(b => b.disabled = true); if (spot.busy) p.querySelectorAll('.pad button, .main').forEach(b => b.disabled = true); return;
  }
  if (mode === 'brick' && sel) {
    const b = find(sel); if (!b) { sel = null; mode = 'step'; return panel(); }
    const part = S.parts[b.part].id, l = level(b.conf), first = b.added ? null : at(addedAt(+sel)).s;
    p.replaceChildren(h('div', { class: 'row' }, h('h2', {}, title(b.part), h('div', { class: 'small' }, `${color(b.color)}${first ? `, added in step ${named(first.no)}` : ''}${unit(sel).length ? `, in a sub-build of ${unit(sel).length}` : ''}`)), btn('Hide', () => { away.add(sel); sel = null; mode = 'step'; panel(); redraw(); }), btn('Done', () => { sel = null; mode = 'step'; panel(); redraw(); })),
      h('div', {}, b.fixed ? [h('b', { class: 'sure' }, b.added ? 'You added this brick' : 'You corrected this brick'), h('span', { class: 'small' }, ' Later steps keep it there.')] : [h('b', { class: l }, rating[l]), h('span', { class: 'small' }, first?.moved?.includes(+sel) ? ': it moved when I solved this step again.' : reason(+sel, S.run.steps[S.born[+sel]]))]),
      h('div', { class: 'row' }, btn(unit(sel).length ? 'Move sub-build' : 'Wrong spot', () => startSpot(sel, part, b.color, b.pose, 'spot'), b.fixed ? '' : 'main'), unit(sel).length ? btn('Move this brick', () => startSpot(sel, part, b.color, b.pose, 'spot', false)) : '', btn('Wrong piece', () => choose('Which piece is it?', v => startSpot(sel, v.part, v.color, b.pose, 'piece'))),
        btn('Shouldn’t be here', () => { if (b.added) edits.added = edits.added.filter(a => a.id !== sel); else edits.bricks[sel] = { step: k, removed: true }; delete edits.ok[k]; sel = null; mode = 'step'; keep(); panel(); redraw(); strip(); }), b.fixed && !b.added && btn('Undo my fix', () => { undoFix(sel); keep(); panel(); redraw(); strip(); })));
    return;
  }
  const next = S.run.steps.findIndex((_, i) => i > k && !edits.ok[i] && doubtful(i)), none = s.skipped.filter(absent), stuck = none.length;
  p.replaceChildren(s.reads.length ? h('div', { class: 'pieces' }, s.reads.map((r, i) => { const e = edits.reads[k + ':' + i], v = S.run.inventory[e ?? r.inv], l = e != null ? 'sure' : readScore(r), slot = h('div', { class: 'none' }, book ? '' : 'booklet not open');
      if (book) book.crop(s.page, r.bbox, 3).then(c => slot.isConnected && slot.replaceWith(c)).catch(() => {});
      return pieceCard(v, () => { mark(r.bbox); choose(`I read this as ${r.qty}× ${v.name}. What is it?`, (x, j) => { if (j === r.inv) delete edits.reads[k + ':' + i]; else edits.reads[k + ':' + i] = j; delete edits.ok[k]; keep(); panel(); strip(); }, r.cands.map(c => c[1])); }, { qty: r.qty, left: slot, cls: l, tag: e != null ? 'Corrected' : word[l] }); })) : h('div', { class: 'row' }, 'I read no new pieces on this step.'),
    stuck ? h('div', { class: 'small bad' }, `I found no spot for ${say(stuck, 'piece')}: ${tally(none.map(x => skipped(x))).join(', ')}`) : '',
    h('div', { class: 'row' }, h('button', { class: edits.ok[k] ? '' : 'main', 'aria-pressed': String(!!edits.ok[k]), onclick: () => { if (edits.ok[k]) delete edits.ok[k]; else edits.ok[k] = true; keep(); strip(); if (edits.ok[k] && k < S.run.steps.length - 1) goStep(k + 1); else panel(); } }, edits.ok[k] ? '✓ Marked right' : 'All right'),
      btn('Brick missing', () => choose('Which piece is missing?', v => startSpot('m' + Date.now().toString(36), v.part, v.color, null, 'missing'), [...new Set(s.reads.map((r, i) => edits.reads[k + ':' + i] ?? r.inv))])), btn(edits.notes[k] ? 'Edit note' : 'Note', note), next >= 0 && btn('Next doubt ›', () => goStep(next))),
    s.moved ? h('div', { class: 'small' }, solvedAgain()) : '',
    h('div', { class: 'small' }, 'Tap a brick or a piece to correct it. ', h('a', { href: '#', onclick: about }, 'About')));
}
const tally = l => [...new Set(l)].map(x => { const n = l.filter(y => y === x).length; return n > 1 ? `${n}× ${x}` : x; });
// Not every piece on the solver's list of leftovers is absent: if as many as the set has are in the build, it did get its spot.
function absent([id]) {
  const m = /^\('([^@'][^']*)', (-?\d+)\)$/.exec(id), v = m && S.run.inventory.find(v => v.part === m[1] && v.color === +m[2]); if (!v) return true;
  return bricks().filter(b => S.parts[b.part].id === v.part && b.color === v.color).length < v.qty;
}
// A piece without a spot: ("part", colour) as the solver writes it, a ready-made group (@...), or a LEGO element with its name.
function skipped([id, text]) {
  const m = /^\('([^']+)', (-?\d+)\)$/.exec(id); if (!m) return text ?? id; if (m[1][0] === '@') return 'a sub-build';
  return S.run.inventory.find(v => v.part === m[1] && v.color === +m[2])?.name ?? S.parts[S.index[m[1]]]?.name ?? m[1];
}
function solvedAgain() {
  const e = at(k), pct = x => Math.round((1 - x) * 100) + '%', n = e.s.new.filter(i => e.s.moved.includes(i)).length;
  return `Solved again after your fix: ${n ? `${say(n, 'new brick')} moved` : 'no new brick moved'}` + (e.s.left != null && e.left0 != null ? `, explains ${pct(e.s.left)} of the picture (was ${pct(e.left0)}).` : '.');
}
// The line above the panes that says how far solving again has come.
function progress() {
  const b = $('again'), show = (text, ...buttons) => { b.hidden = false; b.replaceChildren(h('span', {}, text), ...buttons); }, n = again?.todo() ?? 0;
  if (again?.running) show(`Solving step ${named(S.run.steps[Math.min(again.now, S.run.steps.length - 1)].no)} again, ${n} to go`, btn('Stop', () => again.stop()));
  else if (again?.error) show(`Solving again stopped: ${again.error}`, btn('Try again', () => again.start()));
  else if (n && !book) show('Open the booklet and I can solve later steps again with your fixes.');
  else if (n) show(`${say(n, 'step')} not solved again yet`, btn('Solve again', () => again.start(), 'main'));
  else if (again?.report?.done) show(`Solved ${say(again.report.steps, 'step')} again, ${say(again.report.moved.size, 'brick')} moved`, btn('OK', () => { again.report = null; progress(); }));
  else b.hidden = true;
}
function solved(i) {       // a step came back, or solving started or ended
  progress(); if (i == null) { strip(); if (mode === 'step') panel(); redraw(); return; } strip(); if (i !== k) return;
  if (spot) spot.rest = spot.places = null; else { if (sel && !find(sel)) { sel = null; mode = 'step'; } if (atHome) home(); panel(); } redraw();
}
function reason(inst, first) {
  if (!first?.why?.[inst]) return ''; const w = first.why[inst], t = []; if (w.includes('h')) t.push('hardly visible in the picture'); if (w.includes('m')) t.push('the picture there doesn’t match well'); if (w.includes('r')) t.push('another spot fits nearly as well'); if (w.includes('s')) t.push('the whole step fits poorly'); if (w.includes('t')) t.push('two viewing angles fitted, so it may be on the wrong side'); return t.length ? ': ' + t.join('; ') : '';
}
function score() {
  const s = step(), c = stepScore(k), l = level(c), n = bricks().length, d = doubtful(k);
  $('score').replaceChildren(h('span', { class: 'chip' }, `Step ${named(s.no)}, ${say(n, 'brick')}`), c != null && !apart.on ? h('span', { class: 'chip ' + l }, `${rating[l]}${d ? `, ${say(d, 'doubtful brick')}` : ''}`) : '', showMain ? h('span', { class: 'chip' }, 'Main build, set aside') : s.kind === 'section' ? h('span', { class: 'chip' }, 'Separate section') : '');
  $('other').hidden = !s.main; $('other').textContent = showMain ? 'This section' : 'Main build'; $('home').disabled = !s.view; $('compare').hidden = !book || !s.view || showMain || apart.on; $('apart').hidden = showMain || mode === 'spot' || !bricks().some(current()); $('apart').setAttribute('aria-pressed', String(apart.on)); $('apart').textContent = apart.on ? 'Put together' : 'Pull apart'; $('away').hidden = !away.size; $('away').textContent = `Show ${say(away.size, 'hidden brick')}`; $('only').textContent = `Old bricks: ${LOOKS[look]}`; $('only').hidden = showMain;
}
function strip() {
  $('strip').replaceChildren(...S.run.steps.map((s, i) => { const c = stepScore(i), wait = again?.sum(i) && !again.valid(i), l = edits.ok[i] ? 'sure' : level(c); return h('span', { class: l + (i === k ? ' now' : '') + (wait ? ' wait' : '') + (again?.model(i) !== again?.model(Math.max(i - 1, 0)) ? ' new' : ''), role: 'listitem', title: `Step ${named(s.no)}`, style: `height:${c == null ? 30 : 30 + 65 * Math.max((c - 0.4) / 0.6, 0)}%` }); }));
  $('prev').disabled = k === 0; $('next').disabled = k === S.run.steps.length - 1;
}
function choose(question, done, first = []) {
  const d = $('dialog'), inv = S.run.inventory, order = [...first, ...inv.keys()].filter((v, i, a) => a.indexOf(v) === i && inv[v].part);
  d.replaceChildren(h('div', { class: 'row' }, h('h2', {}, question), btn('Cancel', () => { d.close(); mark(); })), h('div', { class: 'grid' }, order.map(i => pieceCard(inv[i], () => { d.close(); mark(); done(inv[i], i); })))); d.showModal(); d.scrollTop = 0;
}
function note() {
  const d = $('dialog'), t = h('textarea', { placeholder: 'What should I know about this step?' }); t.value = edits.notes[k] ?? '';
  d.replaceChildren(h('h2', {}, `Note on step ${named(step().no)}`), t, h('div', { class: 'row' }, btn('Cancel', () => d.close()), btn('Everything is wrong from here', () => { t.value = ('Everything is wrong from here. ' + t.value).trim(); }), btn('Save', () => { const v = t.value.trim(); if (v) edits.notes[k] = v; else delete edits.notes[k]; keep(); d.close(); panel(); }, 'main'))); d.showModal();
}

function about(e) {
  e?.preventDefault(); const d = $('dialog'), a = (t, u) => h('a', { href: u, target: '_blank', rel: 'noopener' }, t);
  d.replaceChildren(h('div', { class: 'row' }, h('h2', {}, 'About'), btn('Close', () => d.close())), h('p', {}, 'Left: the booklet page. Right: what the solver built from it. Outlines in orange or red mark bricks it is less sure of, and the bars show each step’s confidence.'),
    h('p', {}, 'Confidence is a rating worked out from how well each brick matches the page and how close the second choice came. It is not a promise: some mistakes get a high rating.'), h('p', {}, 'Your booklets and fixes stay in this browser until you send the fixes yourself.'),
    h('p', { class: 'small' }, 'Brick shapes from the ', a('LDraw Parts Library', 'https://www.ldraw.org'), ' and its authors (', a('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'), '), converted for this page. Connection points from BrickNet. Catalogue data from Rebrickable. PDF display by PDF.js (Apache 2.0). LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or endorse this page.')); d.showModal();
}

// ---- Sending corrections ----
const total = () => Object.values(edits.bricks).filter(e => !e.lead).length + edits.added.length + Object.keys(edits.reads).length + Object.keys(edits.notes).length;
const count = () => { $('review').textContent = `Fixes: ${total()}`; };
function fixes() {
  const no = i => S.run.steps[i].no, name = (p, c) => `${color(c)} ${S.parts[S.index[p]]?.name ?? p}`, out = [], r = p => p.map(x => +x.toFixed(3));
  for (const [id, e] of Object.entries(edits.bricks)) { const [p, c] = S.run.inst[id], was = poseAt(e.step, +id), kind = e.kept ? 'kept' : e.removed ? 'extra' : e.part ? (e.part === p ? 'wrong_colour' : 'wrong_part') : 'wrong_place';
    out.push({ id: 'b' + id, i: e.step, kept: e.kept, text: `${name(p, c)}: ` + (e.removed ? 'should not be here' : e.part ? `is really ${name(e.part, e.color)}` : e.lead ? 'moved with its sub-build' : e.pose && near(e.pose, poseAt(e.step, +id) ?? e.pose.map(() => 1e9), 0.5) ? 'back to the spot where I had it at first' : 'is in the wrong spot'), undo: () => undoFix(id), data: { step: no(e.step), index: e.step, kind, inst: +id, part: p, color: c, was, ...(e.part && { new_part: e.part, new_color: e.color }), ...(e.pose && { pose: r(e.pose) }) } }); }
  for (const a of edits.added) out.push({ id: a.id, i: a.step, text: `${name(a.part, a.color)}: missing`, undo: () => edits.added = edits.added.filter(x => x !== a), data: { step: no(a.step), index: a.step, kind: 'missing', part: a.part, color: a.color, pose: r(a.pose), anchor: a.anchor } });
  for (const [id, j] of Object.entries(edits.reads)) { const [i, n] = id.split(':').map(Number), q = S.run.steps[i].reads[n]; out.push({ id: 'r' + id, i, text: `Read ${S.run.inventory[q.inv].name}, but it is ${S.run.inventory[j].name}`, undo: () => delete edits.reads[id], data: { step: no(i), index: i, kind: 'misread_piece', read: n, page: S.run.steps[i].page, bbox: q.bbox, was: S.run.inventory[q.inv].id, element: S.run.inventory[j].id } }); }
  for (const [i, t] of Object.entries(edits.notes)) out.push({ i: +i, text: `Note: ${t}`, undo: () => delete edits.notes[i], data: { step: no(i), index: +i, kind: 'note', text: t } });
  return out.sort((a, b) => a.i - b.i);
}
// The same corrections for solving again on this device.
const solverFixes = () => fixes().filter(x => x.id).map(x => ({ id: x.id, data: x.data }));
function message() {
  const f = fixes(), ok = Object.keys(edits.ok).map(i => S.run.steps[i].no), json = { format: 'lego-set-learn fixes 1', set: S.run.set, solver: S.run.solver, recorded: S.run.recorded, right_steps: ok, fixes: f.map(x => x.data) };
  return `Corrections for ${S.run.title} (${S.run.set})\n${f.filter(x => !x.kept).map(x => `- Step ${named(x.data.step)}: ${x.text}`).join('\n') || '- No fixes'}${ok.length ? `\nSteps marked right: ${ok.map(named).join(', ')}` : ''}\n\n\`\`\`json\n${JSON.stringify(json)}\n\`\`\``;
}
function send() {
  const d = $('dialog'), f = fixes(), ok = Object.keys(edits.ok).length, text = message(), done = h('span', { class: 'small' }), copy = async () => { try { await navigator.clipboard.writeText(text); done.textContent = 'Copied. Paste it into the project thread.'; } catch { const t = h('textarea'); t.value = text; d.append(t); t.select(); done.textContent = 'Copy the text below.'; } };
  d.replaceChildren(h('div', { class: 'row' }, h('h2', {}, `${say(total(), 'fix', 'fixes')} for ${S.run.title}`), btn('Close', () => d.close())),
    f.length || ok ? h('p', { class: 'small' }, `Send these to Claude in the LegoBits thread.${ok ? ` ${say(ok, 'step')} marked right will be included.` : ''}`) : h('p', {}, 'Nothing yet. Tap a brick or a piece that looks wrong.'),
    h('ul', {}, f.filter(x => !x.kept).map(x => h('li', {}, h('span', {}, h('b', {}, `Step ${named(x.data.step)} `), x.text), btn('See', () => { d.close(); goStep(x.i); }), btn('Undo', () => { x.undo(); keep(); send(); panel(); redraw(); strip(); })))),
    f.length || ok ? h('div', { class: 'row' }, btn('Copy for Claude', copy, 'main'), navigator.share && btn('Share…', () => navigator.share({ text }).catch(() => {})), done) : '');
  const old = earlier(); if (old.length) d.append(h('p', { class: 'small' }, `This set has been solved again since you made some fixes. They do not fit the new result, but they are still here. `, btn('Copy the earlier fixes', async e => {
    const b = e.target, text = `Corrections for ${S.run.title} (${S.run.set}) on an earlier result\n\n\`\`\`json\n${JSON.stringify({ format: 'lego-set-learn edits 1', set: S.run.set, earlier: old })}\n\`\`\``;
    try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; } catch { const t = h('textarea'); t.value = text; d.append(t); t.select(); } })));
  if (!d.open) d.showModal();
}

// ---- Moving about ----
function goStep(i) { if (i < 0 || i >= S.run.steps.length) return; if (i !== k) away.clear(); k = i; job++; sel = null; spot = null; mode = 'step'; showMain = false; atHome = true; home(); strip(); panel(); redraw(); showPage().catch(console.error); try { localStorage.setItem('step-' + S.run.set, k); } catch {} }
async function openSet(id) {
  const data = await loadSet('sets/' + id); if (again) { again.close(); again.changed = () => {}; again = null; } S = data; S.first = {}; S.born = {}; S.run.steps.forEach((s, i) => s.new.forEach(n => S.born[n] ??= i)); for (const s of S.run.steps) for (const [i, c] of Object.entries(s.conf ?? {})) S.first[i] ??= c;
  edits = blank(); try { edits = { ...edits, ...JSON.parse(localStorage.getItem(drawer()) ?? '{}') }; k = Math.min(+(localStorage.getItem('step-' + id) ?? 0) || 0, S.run.steps.length - 1); localStorage.setItem('set', id); } catch { k = 0; }
  again = new Again(S, { picture: v => { if (!book) throw new Error('the booklet is closed'); return book.picture(v); }, changed: solved }); again.update(solverFixes());
  thumbs.clear(); book = null; paper = null; core = null; gpu?.setSet(S, S.run.colors); $('sets').value = id; count();
  const info = index.find(s => s.set === id); $('openText').textContent = `${S.run.title} (${id}), ${S.run.booklet.pages} pages.`; $('pdfLink').href = info.booklet; goStep(k); again.restore().then(() => { if (S === data && !again.running) { goStep(k); progress(); } }).catch(console.error);
  Solver.load(await (await fetch('core.wasm', { cache: 'no-cache' })).arrayBuffer()).then(c => { if (S !== data) return; c.setParts(S, S.run.colors); core = c; }).catch(console.error);
  const buf = await saved(id); if (buf && S === data) { const b = await Book.open(buf).catch(() => null); if (S !== data) return; book = b; goStep(k); progress(); }
}
async function chooseFile(file) {
  if (!file) return; const note = $('openNote'), data = S; note.textContent = 'Opening…'; note.classList.remove('bad');
  try {
    const buf = await file.arrayBuffer(), hash = await sha256(buf), known = index.find(s => s.sha256 === hash);
    if (known && known.set !== S.run.set) { await save(known.set, buf); return openSet(known.set); }
    const b = await Book.open(buf); if (S !== data) return;
    if (hash !== S.run.booklet.sha256 && b.pages !== S.run.booklet.pages) throw new Error(`That PDF has ${b.pages} pages, but this booklet has ${S.run.booklet.pages}. Is it another set?`);
    await save(S.run.set, buf); book = b; goStep(k); progress();
  } catch (e) { note.textContent = e.message; note.classList.add('bad'); }
}
$('file').onchange = e => { chooseFile(e.target.files[0]); e.target.value = ''; };
$('sets').onchange = e => openSet(e.target.value).catch(fail);
$('prev').onclick = () => goStep(k - 1); $('next').onclick = () => goStep(k + 1); $('review').onclick = send;
for (const [id, x, y] of [['turnLeft', -1, 0], ['turnRight', 1, 0], ['tiltUp', 0, -1], ['tiltDown', 0, 1]]) $(id).onclick = () => quarter(x, y);
$('apart').onclick = () => setApart(!apart.on); $('away').onclick = showAll;
$('home').onclick = () => { home(); redraw(); }; $('only').onclick = () => { look = (look + 1) % LOOKS.length; if (apart.on && !spot && look !== 1) home(); score(); redraw(); }; $('other').onclick = () => { showMain = !showMain; sel = null; mode = 'step'; home(); panel(); redraw(); };
{ const s = $('strip'), at = e => { const r = s.getBoundingClientRect(), i = Math.floor((e.clientX - r.left) / r.width * S.run.steps.length); if (i !== k) goStep(Math.min(Math.max(i, 0), S.run.steps.length - 1)); }; let on = false; s.onpointerdown = e => { on = true; s.setPointerCapture(e.pointerId); at(e); }; s.onpointermove = e => on && at(e); s.onpointerup = s.onpointercancel = () => on = false; }
{ const c = $('compare'), pic = $('picture'); let holding = false;
  const start = async e => { e.preventDefault(); if (holding || !book) return; holding = true; c.setPointerCapture?.(e.pointerId); if (!atHome) home(); paint(); const v = step().view, [x, y, w, ht] = cam.box, d = Math.min(devicePixelRatio || 1, 3), p = await book.crop(v.page, v.bbox, w * d / (v.bbox[2] - v.bbox[0])); if (!holding) return; pic.width = p.width; pic.height = p.height; pic.getContext('2d').drawImage(p, 0, 0); Object.assign(pic.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: ht + 'px' }); pic.hidden = false; };
  const stop = () => { holding = false; pic.hidden = true; }; c.onpointerdown = start; c.onpointerup = c.onpointercancel = stop; c.oncontextmenu = e => e.preventDefault(); }
addEventListener('keydown', e => { if ($('dialog').open || !S || e.target.closest('select, textarea')) return; if (e.key === 'ArrowLeft') goStep(k - 1); if (e.key === 'ArrowRight') goStep(k + 1); if (e.key === 'Escape') spot ? cancelSpot() : (sel = null, mode = 'step', panel(), redraw()); });
new ResizeObserver(() => { redraw(); }).observe(canvas); new ResizeObserver(() => { if (S) showPage().catch(console.error); }).observe($('page'));
// Phones may take the GPU away while the page is in the background: start again, but not for ever.
let starts = 0;
async function startGpu() {
  try { const g = await Renderer.create(); gpu = g; g.lost.then(i => { console.warn('GPU lost', i.reason, i.message); gpu = null; if (starts++ < 5) startGpu(); else fail(new Error('The 3D view stopped working. Reload the page to try again.')); });
    if (S) { g.setSet(S, S.run.colors); thumbs.clear(); panel(); redraw(); } } catch (e) { fail(e); }
}
function fail(e) { console.error(e); $('fail').textContent = e.message; $('fail').hidden = false; }

(async () => {
  index = await (await fetch('sets/index.json', { cache: 'no-cache' })).json(); $('sets').replaceChildren(...index.map(s => h('option', { value: s.set }, `${s.title} (${s.set}${s.unfinished ? ', unfinished' : ''})`)));
  await startGpu();
  let id; try { id = localStorage.getItem('set'); } catch {} await openSet(index.some(s => s.set === id) ? id : index[0].set);
})().catch(fail);
