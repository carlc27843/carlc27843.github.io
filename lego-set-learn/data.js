// Loads a recorded solver run and the shapes of its bricks.
async function gunzip(buf) {
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
export function readParts(buf) {
  const n = new DataView(buf).getUint32(0, true);
  const parts = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
  return { parts, body: buf.slice(4 + n), index: Object.fromEntries(parts.map((p, i) => [p.id, i])) };
}
export async function loadSet(dir) {
  const get = async f => { const r = await fetch(`${dir}/${f}`, { cache: 'no-cache' }); if (!r.ok) throw new Error(`${f}: ${r.status}`); return r; };
  const [run, bin] = await Promise.all([get('run.json').then(r => r.json()), get('parts.bin.gz').then(r => r.arrayBuffer()).then(gunzip)]);
  return { run, ...readParts(bin) };
}

// 3x4 matrices, row by row: the pose of a brick in LDraw units, -Y up.
export const ID = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
export function mul(a, b) {
  const o = new Array(12);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) o[4 * r + c] = a[4 * r] * b[c] + a[4 * r + 1] * b[4 + c] + a[4 * r + 2] * b[8 + c] + (c === 3 ? a[4 * r + 3] : 0);
  return o;
}
export function inverse(m) {
  const o = [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0];
  for (let r = 0; r < 3; r++) o[4 * r + 3] = -(o[4 * r] * m[3] + o[4 * r + 1] * m[7] + o[4 * r + 2] * m[11]);
  return o;
}
export const near = (a, b, t = 0.5) => a.every((v, i) => Math.abs(v - b[i]) < (i % 4 === 3 ? t : 0.05));
