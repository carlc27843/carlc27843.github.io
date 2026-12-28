// Keeps the steps that were solved again after corrections, and knows which ones still need it.
// The recorded run is never changed: corrections always refer to it, and a step solved again only replaces what is shown.
import { plan, another } from './search.js?v=18';
import { saved, save } from './book.js?v=18';
const FORM = 7;      // raise when kept results no longer fit the code

export class Again {
  // picture(view) gives the step's picture, or throws; changed(index | null) is called after every step and change of state
  constructor(set, { picture, changed }) { Object.assign(this, { set, run: set.run, picture, changed, steps: [], fixes: [], job: 0, running: false, now: null, error: null, report: null }); }
  get key() { return 'again-' + this.run.set; }
  async restore() { const o = await saved(this.key); if (o?.form === FORM && o.recorded === this.run.recorded && o.solver === this.run.solver && o.run === this.run.id && !this.steps.length) this.steps = o.steps; }
  keep() { return save(this.key, { form: FORM, recorded: this.run.recorded, solver: this.run.solver, run: this.run.id, steps: this.steps }); }

  // fixes: [{ id, data }], data as in the corrections JSON. Returns whether anything changed that matters to the solver.
  update(fixes) {
    const before = this.fixes.map(f => f.id + f.json).join('\n');
    this.fixes = fixes.map(({ id, data }) => ({ id, data, json: JSON.stringify(data), from: plan(this.run, [data]).from })).filter(f => f.from < this.run.steps.length); this.sums = [];
    if (this.fixes.map(f => f.id + f.json).join('\n') === before) return false; this.report = null; this.error = null; return true;
  }
  // The corrections that matter to a step: earlier ones of the same model. Some booklets hold more than one.
  at(i) { return this.fixes.filter(f => f.from <= i && this.model(f.from) === this.model(i)); }
  model(i) { if (!this.models) { let n = 0; this.models = this.run.steps.map((_, s) => another(this.run, s) ? ++n : n); } return this.models[i]; }
  sum(i) { return this.sums[i] ??= this.at(i).map(f => f.id + f.json).join('\n'); }
  valid(i) { return this.sum(i) === (this.steps[i]?.sum ?? ''); }
  // The step as solved again, unless it rests on a correction that has been taken back.
  step(i) { const e = this.steps[i]; return e && Object.keys(e.fixes).every(id => this.fixes.some(f => f.id === id)) ? e : null; }
  todo() { let n = 0; for (let i = 0; i < this.run.steps.length; i++) if (this.sum(i) && !this.valid(i)) n++; return n; }
  first() { for (let i = 0; i < this.run.steps.length; i++) if (this.sum(i) && !this.valid(i)) return i; return -1; }

  start() {
    const from = this.first(); this.running = false; this.now = null; if (from < 0) { this.finish(); return; }
    if (!this.worker) {
      this.worker = new Worker(new URL('./again-worker.js?v=18', import.meta.url), { type: 'module' }); this.worker.onmessage = e => this.hear(e.data);
      this.worker.onerror = e => { e.preventDefault?.(); this.fail(e.message || 'this browser could not start it'); };
      const { run, parts, body } = this.set; this.worker.postMessage({ load: { run, parts, body } });
    }
    // Added bricks are numbered after the recorded ones, in this order.
    const kind = f => f.data.kind === 'misread_piece' ? 0 : f.data.kind === 'missing' ? 2 : 1, order = [...this.fixes].sort((a, b) => kind(a) - kind(b)), N = this.run.inst.length, prev = from ? this.steps[from - 1] : null; let state = null;
    this.ids = order.filter(f => f.data.kind === 'missing').map(f => f.id);
    if (prev && this.sum(from - 1)) { const move = l => l && l.map(([i, p]) => [i < N ? i : N + this.ids.indexOf(prev.ids[i - N]), prev.poses[p]]); state = { parts: move(prev.s.parts), main: move(prev.s.main) }; }
    this.running = true; this.error = null; this.report ??= { steps: 0, moved: new Set() }; this.now = from; this.worker.postMessage({ solve: { job: ++this.job, fixes: order.map(f => f.data), from, state } }); this.changed(null);
  }
  async hear(m) {
    if (m.job !== this.job || !this.running) return;
    if (m.ask) {
      try { const v = this.run.steps[m.step].view, p = await this.picture(v), image = { width: p.width, height: p.height, data: p.data }; this.worker?.postMessage({ picture: { ask: m.ask, image } }, [p.data.buffer]); }
      catch (e) { this.worker?.postMessage({ picture: { ask: m.ask, error: e.message } }); }
    } else if (m.result) {
      const { index: i, step, inst, poses } = m.result, was = this.run.steps[i], N = this.run.inst.length, moved = new Set(step.moved);
      step.conf = {}; for (const n of step.new) if (n < N && !moved.has(n) && !step.fixed.includes(n) && was.conf?.[n] != null) step.conf[n] = was.conf[n];      // the same spot again: its rating still holds
      this.steps[i] = { sum: this.sum(i), fixes: Object.fromEntries(this.at(i).map(f => [f.id, f.json])), s: step, inst, poses, ids: this.ids, left0: was.left };
      this.report.steps++; for (const n of step.new) if (moved.has(n)) this.report.moved.add(n); this.now = i + 1; if (this.report.steps % 2 === 0) this.keep();
      if (i + 1 >= this.run.steps.length || this.valid(i + 1)) this.start(); this.changed(i);
    } else if (m.error) this.fail(m.error); else if (m.done) this.start();
  }
  // Ends the worker too: its memory is worth having back on a phone.
  close() { this.running = false; this.now = null; this.job++; this.worker?.terminate(); this.worker = null; }
  finish() { this.close(); if (this.report?.steps) { this.report.done = true; this.keep(); } this.changed(null); }
  stop() { this.close(); this.report = null; this.keep(); this.changed(null); }
  fail(text) { this.close(); this.report = null; this.error = text; this.keep(); this.changed(null); }
}
