// Starts the game in a web page, and runs it.
import createSnojai from './built/snojai.js';
import { Renderer } from './renderer.js';
import { Controls } from './controls.js';
import { Speaker } from './speaker.js';
import { seal } from './seal.js';

const kMaxLoose = 32000;       // sj::kMaxLoose
const kMaxPixelHeight = 1200;  // the painterly look does not need every pixel of a sharp screen
const kMineSplats = 6000000;   // sj::Mine::kMemory
const kFrame = 1000 / 60;

const $ = id => document.getElementById(id);
const canvas = $('view');
const touch = matchMedia('(pointer: coarse)').matches;
$('silent').textContent = touch ? 'Tap for sound' : 'Click or press a key for sound';

// An iPad that runs out of memory closes the page without a word, and then opens it again. So the page notes down what
// it is doing, and crosses that out when it is left in the usual way. A note that is still there means it was cut short.
const notes = {
  doing: null,
  read() { try { return localStorage.getItem('doing'); } catch { return null; } },
  write(text) { try { text ? localStorage.setItem('doing', text) : localStorage.removeItem('doing'); } catch {} },
  now(text) { this.doing = text; if (!document.hidden) this.write(text); },
};
addEventListener('pagehide', () => notes.write(null));
addEventListener('pageshow', e => { if (e.persisted) notes.write(notes.doing); });
document.addEventListener('visibilitychange', () => notes.write(document.hidden ? null : notes.doing)); // it may be closed while out of sight, and that is fine

function fail(error) {
  console.error(error);
  notes.now(null);
  $('loading').hidden = false;
  $('loading').className = 'failed';
  $('message').textContent = error.message ?? String(error);
  $('dots').hidden = true;
}

async function main() {
  await seal();
  const speaker = new Speaker(), cutShort = notes.read();
  if (cutShort) { // do not go round and round
    $('message').textContent = `Last time, the browser closed the page while ${cutShort}. It may have run out of memory. ${touch ? 'Tap' : 'Click'} to try again`;
    $('dots').hidden = true;
    notes.write(null);
    await new Promise(done => addEventListener('pointerup', done, { once: true }));
    $('message').textContent = 'Loading';
    $('dots').hidden = false;
  }
  notes.now('building the park');
  const began = performance.now();
  const [renderer, game] = await Promise.all([Renderer.create(canvas), createSnojai()]);
  const bytes = (at, size) => new Uint8Array(game.wasmMemory.buffer, at >>> 0, size); // made afresh each time, because the memory can grow
  const got = performance.now();
  game._snojaiStart(crypto.getRandomValues(new Uint32Array(1))[0]);
  while (!game._snojaiReady()) await new Promise(done => setTimeout(done, 50));
  const sculpted = performance.now(), splats = game._snojaiSplatCount();
  notes.now('giving the park to the graphics chip');
  renderer.loadPark(bytes(game._snojaiSplats(), splats * 32), game._snojaiMostInDraw(), kMaxLoose);
  await renderer.device.queue.onSubmittedWorkDone();
  game._snojaiStartMine();
  renderer.loadMine(kMineSplats);
  const loaded = performance.now();
  const report = {
    loadSeconds: (loaded - began) / 1000, sculptSeconds: (sculpted - got) / 1000, copySeconds: (loaded - sculpted) / 1000,
    splats, memoryMB: game.wasmMemory.buffer.byteLength / 1048576, cores: navigator.hardwareConcurrency, graphics: renderer.adapterInfo?.description || renderer.adapterInfo?.vendor || '',
  };
  console.log('Snojai loaded', report);
  let stop = () => {};
  renderer.device.lost.then(info => { if (info.reason !== 'destroyed') { stop(); fail(new Error(`The graphics chip stopped: ${info.message} Reload the page to play again.`)); } });
  speaker.join(game);
  notes.now('waiting to start');
  await firstPress(speaker);
  notes.now('playing');
  document.body.classList.remove('waiting');
  stop = play(renderer, game, bytes, report, speaker);
}

// Browsers play no sound until the player has clicked or pressed a key, and the opening is better with its music.
// If that has happened by now, it starts by itself.
async function firstPress(speaker) {
  if (speaker.context) await Promise.race([speaker.context.resume().catch(() => {}), new Promise(done => setTimeout(done, 300))]);
  if (!speaker.held) return;
  $('message').textContent = touch ? 'Tap to start' : 'Click or press any key to start';
  $('dots').hidden = true;
  await new Promise(done => {
    let asked = false, was = true;
    const look = setInterval(() => { // a controller does not count as a press, so say so before it starts without sound
      const now = [...navigator.getGamepads()].some(p => p?.buttons.some(b => b.pressed));
      if (now && !was) {
        if (asked) go();
        asked = true;
        $('message').textContent = `${touch ? 'Tap the screen' : 'Click or press a key'} for sound, or press the controller again to start without it`;
      }
      was = now;
    }, 30);
    const go = () => { clearInterval(look); done(); };
    for (const kind of ['keydown', 'pointerup']) addEventListener(kind, go, { once: true });
  });
}

// Gives the graphics chip whatever has been dug or painted in the mine. The finished mine arrives all at once,
// so it goes over a little in each frame, unless he is already down there.
function sendMine(renderer, game, bytes, mining) {
  const count = game._snojaiUnsentCount();
  if (!count) return;
  const ranges = new Uint32Array(game.wasmMemory.buffer, game._snojaiUnsent(), count * 2), all = bytes(game._snojaiMineSplats(), kMineSplats * 32);
  let sent = 0, room = mining ? Infinity : 200000;
  for (; sent < count && room > 0; sent++) {
    renderer.mine.write(all, ranges[sent * 2], ranges[sent * 2 + 1]);
    room -= ranges[sent * 2 + 1];
  }
  game._snojaiSent(sent);
}

function play(renderer, game, bytes, report, speaker) {
  const controls = new Controls(canvas, speaker);
  setUpButtons(controls, speaker);
  let running = true, last = performance.now(), quality = 1, frames = 0, statsAt = last, work = 0, slowest = 0, shown = 0, usual = kFrame;

  function adjustQuality(gap) {
    // Draw fewer, larger dabs if the graphics chip falls behind, and recover slowly.
    // Safari does part of the work where neither of the two times can see it, so late frames count too. But a browser may
    // hold the page at 30 frames a second to save power, which no lower detail can cure, so on their own they only go so far.
    if (gap < 250) usual += (gap - usual) * 0.05;
    const late = usual > 19;
    if (renderer.gpuMs > 14.5) quality = Math.max(0.4, quality - 0.01);
    else if (late) quality = Math.max(Math.min(quality, renderer.gpuMs ? 0.65 : 0.4), quality - 0.005);
    else if (usual < 17.5 && renderer.gpuMs < 10.5) quality = Math.min(1, quality + 0.0005);
  }

  function frame(now) {
    if (!running) return;
    requestAnimationFrame(frame);
    const gap = now - last;
    if (gap < kFrame * 0.75) return; // 60 a second is plenty on a screen that can do 120
    last = now;
    step(gap);
  }

  function step(gap) {
    const start = performance.now();
    const i = controls.read();
    game._snojaiUpdate(gap / 1000, i.moveX, i.moveY, i.lookX, i.lookY, i.dragX, i.dragY, i.run, i.brake, i.aimX, i.aimY, i.jump, i.jumpHeld, i.tube, i.honk, i.gather, i.toss, i.skip);
    controls.armed = !!game._snojaiArmed();
    const mining = !!game._snojaiMining();
    if (mining !== controls.mining) $('snow').textContent = mining ? 'Dig' : 'Snow';
    controls.mine(mining);
    sendMine(renderer, game, bytes, game._snojaiInMine());
    speaker.buzz(controls.pad, start);
    if ($('silent').hidden === speaker.held) $('silent').hidden = !speaker.held;
    canvas.classList.toggle('aiming', controls.armed && controls.pointing); // the candy ring stands in for the arrow
    adjustQuality(gap);

    const sharp = Math.min(devicePixelRatio, kMaxPixelHeight / Math.max(canvas.clientHeight, 1));
    renderer.fitTargets(Math.max(1, Math.round(canvas.clientWidth * sharp)), Math.max(1, Math.round(canvas.clientHeight * sharp)));
    const draws = game._snojaiBuild(renderer.width, renderer.height, quality);
    renderer.draw(bytes(game._snojaiFrame(), 480), bytes(game._snojaiDraws(), draws * 128), bytes(game._snojaiLoose(), game._snojaiLooseCount() * 32));

    const end = performance.now();
    work += end - start;
    slowest = Math.max(slowest, gap);
    frames++;
    if (++shown === 3) { // the first ones can be slow to appear
      $('loading').classList.add('gone');
      setTimeout(() => { if (running) $('loading').hidden = true; }, 1100);
    }
    if (end - statsAt > 1000) {
      const graphics = renderer.gpuMs ? `   graphics ${renderer.gpuMs.toFixed(1)} ms` : '';
      $('stats').textContent = `${Math.round(frames * 1000 / (end - statsAt))} frames/s   slowest ${Math.round(slowest)} ms   detail ${Math.round(quality * 100)}%   ` +
        `${Math.round(game._snojaiDabsDrawn() / 1000)}k splats${graphics}   game ${(work / frames).toFixed(1)} ms\n` +
        `Loaded in ${report.loadSeconds.toFixed(1)} s   ${Math.round(report.memoryMB)} MB`;
      statsAt = end;
      frames = work = slowest = 0;
    }
  }

  window.snojai = { game, controls, speaker, renderer, report, step, pause: () => { running = false; } }; // for looking at from the browser's console
  requestAnimationFrame(frame);
  return () => { running = false; };
}

function setUpButtons(controls, speaker) {
  const show = () => { for (const b of $('switches').children) b.setAttribute('aria-pressed', speaker.on[b.dataset.what]); };
  for (const b of $('switches').children) b.addEventListener('click', () => { speaker.switch(b.dataset.what); show(); b.blur(); }); // so that space jumps again
  addEventListener('keydown', e => { if (e.code === 'KeyM' && !e.repeat && !e.metaKey && !e.ctrlKey) { speaker.switch('music'); show(); } });
  show();
  $('switches').hidden = false;
  if (matchMedia('(any-pointer: coarse)').matches) $('buttons').hidden = false;
  for (const b of $('buttons').children) {
    b.addEventListener('pointerdown', e => { e.preventDefault(); b.setPointerCapture(e.pointerId); controls.button(b.dataset.does, true); });
    for (const kind of ['pointerup', 'pointercancel']) b.addEventListener(kind, () => controls.button(b.dataset.does, false));
  }
}

main().catch(fail);
