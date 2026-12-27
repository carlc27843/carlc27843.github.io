// The booklet: a PDF the person opens from their own device. It is kept in this browser and never uploaded.
import * as pdfjs from './lib/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = new URL('./lib/pdf.worker.min.mjs', import.meta.url).href;
const PX = 1 / 0.4795;   // solver pixels per PDF point

function store(mode, fn) {
  return new Promise((ok, fail) => {
    const open = indexedDB.open('lego-set-learn', 1); open.onupgradeneeded = () => open.result.createObjectStore('booklets'); open.onerror = () => fail(open.error);
    open.onsuccess = () => { const t = open.result.transaction('booklets', mode), q = fn(t.objectStore('booklets')); t.oncomplete = () => { ok(q.result); open.result.close(); }; t.onerror = t.onabort = () => { fail(t.error); open.result.close(); }; };
  });
}
export const saved = set => store('readonly', s => s.get(set)).catch(() => null);
export const save = (set, buf) => store('readwrite', s => s.put(buf, set)).catch(() => null);
export async function sha256(buf) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2, '0')).join(''); }

export class Book {
  static async open(buf) {
    const b = new Book(); b.doc = await pdfjs.getDocument({ data: new Uint8Array(buf.slice(0)), wasmUrl: new URL('./lib/wasm/', import.meta.url).href, isEvalSupported: false }).promise; b.cache = new Map(); return b;
  }
  get pages() { return this.doc.numPages; }
  // Whole page as a canvas about `width` pixels wide.
  async page(i, width) {
    const k = i + ':' + Math.round(width); if (this.cache.has(k)) return this.cache.get(k);
    const job = (async () => { const p = await this.doc.getPage(i + 1), w = p.getViewport({ scale: 1 }).width, vp = p.getViewport({ scale: width / w }), c = Object.assign(document.createElement('canvas'), { width: Math.round(vp.width), height: Math.round(vp.height) }); await p.render({ canvas: c, viewport: vp }).promise; c.points = w; return c; })();
    this.cache.set(k, job); if (this.cache.size > 6) this.cache.delete(this.cache.keys().next().value); return job;
  }
  // Part of a page. box in PDF points, scale in pixels per point.
  async crop(i, box, scale, w = Math.ceil((box[2] - box[0]) * scale), h = Math.ceil((box[3] - box[1]) * scale)) {
    const p = await this.doc.getPage(i + 1), vp = p.getViewport({ scale, offsetX: -box[0] * scale, offsetY: -box[1] * scale }), c = Object.assign(document.createElement('canvas'), { width: w, height: h });
    await p.render({ canvas: c, viewport: vp }).promise; return c;
  }
  // The picture of a step at the solver's own scale.
  async picture(view) { const c = await this.crop(view.page, view.bbox, PX, view.W, view.H); return c.getContext('2d').getImageData(0, 0, view.W, view.H); }
}
