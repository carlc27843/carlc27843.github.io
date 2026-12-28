// Solves later steps again away from the page, so that the app stays usable meanwhile.
// In: { load: { run, parts, body } }, { solve: { job, fixes, from, state } }, { picture: { ask, image } }, { stop: true }
// Out: { job, result }, { job, done }, { job, ask, step } (wants a picture), { error }
import { Search, solveAgain } from './search.js?v=11';
let run, S, current = 0, asked = 0; const waiting = new Map();
const drop = () => { for (const w of waiting.values()) w.fail(new Error('stopped')); waiting.clear(); };
async function load(data) {
  run = data.run; const r = await fetch(new URL('search.wasm?v=11', import.meta.url)); if (!r.ok) throw new Error(`search.wasm?v=11: ${r.status}`);
  const s = await Search.load(await r.arrayBuffer()); s.setParts(data.parts, data.body, run.colors); return s;
}
async function solve({ job, fixes, from, state }) {
  current = job; const picture = step => new Promise((ok, fail) => { const ask = ++asked; waiting.set(ask, { ok, fail }); postMessage({ job, ask, step }); });
  try {
    const s = await S; if (current !== job) return;
    for await (const r of solveAgain(s, run, fixes, { picture, from, state })) {
      // send only the poses that this step uses
      const ids = new Map(), poses = [], own = l => l && l.map(([i, p]) => { if (!ids.has(p)) { ids.set(p, poses.length); poses.push(r.poses[p]); } return [i, ids.get(p)]; });
      const step = { ...r.step, parts: own(r.step.parts), main: own(r.step.main) }; if (current !== job) return;
      postMessage({ job, result: { index: r.index, step, inst: r.inst, poses, ms: r.ms } });
      await new Promise(ok => setTimeout(ok)); if (current !== job) return;      // let a stop or a new correction in
    }
    postMessage({ job, done: true });
  } catch (e) { if (current === job) postMessage({ job, error: e.message }); }
}
onmessage = ({ data }) => {
  if (data.load) { S = load(data.load); S.catch(() => {}); }
  if (data.solve) { drop(); solve(data.solve); }
  if (data.stop) { current = 0; drop(); }
  if (data.picture) { const w = waiting.get(data.picture.ask); waiting.delete(data.picture.ask); data.picture.error ? w?.fail(new Error(data.picture.error)) : w?.ok(data.picture.image); }
};
