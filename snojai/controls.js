// Collects the keyboard, mouse, touch and game controller into what the game understands,
// in the same way as Snojai/App/Controls.mm does for the Mac and iPad apps.
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

// Ignore tiny stick wobble, and ease in so small movements are gentle.
function shape(v) {
  let a = Math.abs(v);
  const dead = 0.12;
  if (a < dead) return 0;
  a = (a - dead) / (1 - dead);
  return Math.sign(v) * a * (0.4 + 0.6 * a);
}
// Turns the view while the cursor is held near its edge.
const edgeTurn = v => Math.sign(v) * clamp((Math.abs(v) - 0.72) / 0.28, 0, 1);

const kReach = 0.34; // how far the knob of the on-screen stick goes from the middle, in widths of its circle

const kButtons = { jump: ['Space'], tube: ['KeyE'], honk: ['KeyQ'], gather: ['KeyR'], toss: ['KeyF'] };
const kUsed = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ...Object.values(kButtons).flat()]);

export class Controls {
  armed = false;  // he has snowballs. Told by the game once per frame
  mining = false; // in the mine the mouse looks round, and its button swings the pickaxe. Told by the game too

  constructor(canvas, speaker, circle) {
    this.canvas = canvas;
    this.circle = circle; // the on-screen stick, with its knob inside
    this.speaker = speaker;
    this.releaseAll();
    this.padWas = {};
    addEventListener('keydown', e => {
      if (!e.repeat && e.code !== 'KeyM') {
        if (this.speaker.spend()) { e.preventDefault(); return; }
        this.skip = true;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || !(kUsed.has(e.code) || e.key === 'Shift')) return;
      if (kUsed.has(e.code)) e.preventDefault(); // so that space and the arrows do not scroll
      this.keys.add(e.code);
      if (e.repeat) return;
      for (const name of ['jump', 'tube', 'honk']) if (kButtons[name].includes(e.code)) this.pressed[name] = true;
    });
    addEventListener('keyup', e => {
      this.keys.delete(e.code);
      if (e.key === 'Meta') this.keys.clear(); // the Mac never says when other keys come up while Command is down
    });
    addEventListener('blur', () => this.releaseAll());
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    canvas.addEventListener('pointerdown', e => this.down(e));
    canvas.addEventListener('pointermove', e => this.move(e));
    addEventListener('mousemove', e => { if (this.holding) this.turn(e.movementX, e.movementY); });
    for (const kind of ['pointerup', 'pointercancel']) canvas.addEventListener(kind, e => this.up(e));
  }

  releaseAll() {
    this.keys = new Set();
    this.held = {};                    // on-screen buttons that are down
    this.skip = false;                 // any key, click or touch since the last frame, to skip the opening
    this.pressed = {};                 // jump, tube and honk since the last frame
    this.dragX = this.dragY = 0;       // in radians
    this.stick = this.look = null;     // the fingers that walk and look round
    this.tilt(0, 0);
    this.pointToss = this.pointing = false;
    this.pointX = this.pointY = 0;     // -1..1 across the view, up is +1
  }

  // Down in the mine the arrow is hidden and stays where it is, so that moving the mouse only looks round.
  get holding() { return document.pointerLockElement === this.canvas; }
  // Call once per frame, with whether he is in the mine. Until the browser agrees to hold the mouse, it asks again at each click.
  mine(mining) {
    if (mining === this.mining) return;
    this.mining = mining;
    if (mining) this.holdMouse();
    else if (this.holding) document.exitPointerLock();
  }
  holdMouse() {
    if (!this.holding && matchMedia('(any-pointer: fine)').matches) this.canvas.requestPointerLock?.()?.catch?.(() => {}); // it may want a click first
  }

  // An on-screen button went down or came up.
  button(name, down) {
    if (down) this.pressed[name] = true;
    this.held[name] = down;
  }

  // Moves the stick, and shows it on the knob. 1 is all the way.
  tilt(x, y) {
    this.stickX = x;
    this.stickY = y;
    const far = kReach * this.circle.offsetWidth / Math.max(Math.hypot(x, y), 1);
    this.circle.firstElementChild.style.transform = `translate(${x * far}px, ${-y * far}px)`;
  }
  // If the touch is on the circle or just outside it, the middle of the circle and how far the knob goes.
  onCircle(e) {
    const box = this.circle.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
    return Math.hypot(e.clientX - x, e.clientY - y) < box.width * 0.65 ? { x, y, reach: box.width * kReach } : null;
  }
  // The finger that walks is here. On the circle it works like a controller's stick, and elsewhere from where it came down.
  walk(e) {
    const { x, y, reach } = this.stick, dx = (e.clientX - x) / (reach ?? 60), dy = (y - e.clientY) / (reach ?? 60);
    if (!reach) { this.tilt(clamp(dx, -1, 1), clamp(dy, -1, 1)); return; }
    const far = Math.hypot(dx, dy) || 1, most = Math.max(far, 1), gentle = shape(far / most) / (far / most);
    this.tilt(dx / most, dy / most); // the knob stays under the finger
    this.stickX *= gentle;
    this.stickY *= gentle;
  }

  aim(e) {
    const box = this.canvas.getBoundingClientRect();
    this.pointX = clamp((e.clientX - box.left) / box.width * 2 - 1, -1, 1);
    this.pointY = clamp(1 - (e.clientY - box.top) / box.height * 2, -1, 1);
    this.pointing = true;
  }
  turn(dx, dy) {
    this.dragX += dx * 0.006;
    this.dragY += dy * 0.005;
  }

  down(e) {
    if (this.speaker.spend()) return;
    this.skip = true;
    if (!this.holding) this.canvas.setPointerCapture(e.pointerId);
    if (e.pointerType === 'mouse') {
      this.last = [e.clientX, e.clientY];
      if (e.button !== 0) return;
      if (this.mining) this.holdMouse();
      if (!this.holding) this.aim(e);
      this.pointToss = this.armed || this.mining;
    } else if (e.clientX < innerWidth * 0.45 && !this.stick) {
      this.stick = { id: e.pointerId, ...(this.onCircle(e) ?? { x: e.clientX, y: e.clientY }) };
      this.walk(e);
    } else if (!this.look) {
      this.look = { id: e.pointerId, x: e.clientX, y: e.clientY };
      this.aim(e);
      this.pointToss = this.armed;
    }
  }
  move(e) {
    if (e.pointerType === 'mouse') {
      if (this.holding) return;
      this.aim(e);
      if (this.last && (this.mining || (e.buttons && !(this.pointToss && e.buttons === 1)))) this.turn(e.clientX - this.last[0], e.clientY - this.last[1]);
      this.last = [e.clientX, e.clientY];
    } else if (this.stick?.id === e.pointerId) {
      this.walk(e);
    } else if (this.look?.id === e.pointerId) {
      if (this.pointToss) this.aim(e);
      else this.turn(e.clientX - this.look.x, e.clientY - this.look.y);
      this.look.x = e.clientX;
      this.look.y = e.clientY;
    }
  }
  up(e) {
    if (e.pointerType === 'mouse') { if (!(e.buttons & 1)) this.pointToss = false; }
    else if (this.stick?.id === e.pointerId) { this.stick = null; this.tilt(0, 0); }
    else if (this.look?.id === e.pointerId) { this.look = null; this.pointToss = false; }
  }

  // What to do in this frame.
  read() {
    const down = (...codes) => codes.some(c => this.keys.has(c)), any = name => down(...kButtons[name]) || !!this.held[name];
    const input = {
      moveX: down('KeyD', 'ArrowRight') - down('KeyA', 'ArrowLeft') + this.stickX,
      moveY: down('KeyW', 'ArrowUp') - down('KeyS', 'ArrowDown') + this.stickY,
      lookX: 0, lookY: 0, dragX: this.dragX, dragY: this.dragY,
      run: +down('ShiftLeft', 'ShiftRight'), brake: 0, aimX: 0, aimY: 0,
      skip: this.skip, jump: !!this.pressed.jump, jumpHeld: any('jump'), tube: !!this.pressed.tube, honk: !!this.pressed.honk,
      gather: any('gather'), toss: any('toss') || (this.pointToss && (this.armed || this.mining)),
    };
    this.pressed = {};
    this.skip = false;
    this.dragX = this.dragY = 0;

    const pad = [...navigator.getGamepads()].find(p => p?.connected && p.mapping === 'standard');
    if (pad) { // on a DualSense, 0 is cross, 1 circle, 2 square and 3 triangle
      const on = i => !!pad.buttons[i]?.pressed;
      input.moveX += shape(pad.axes[0]) + on(15) - on(14);
      input.moveY += -shape(pad.axes[1]) + on(12) - on(13);
      input.lookX = shape(pad.axes[2]);
      input.lookY = -shape(pad.axes[3]);
      input.gather ||= on(4);
      input.toss ||= on(5);
      if (input.lookX || input.lookY || on(5)) this.pointing = false; // aiming with the stick
      input.run = Math.max(input.run, pad.buttons[7]?.value ?? 0);
      input.brake = pad.buttons[6]?.value ?? 0;
      const now = { jump: on(0), tube: on(1) || on(2), honk: on(3) };
      for (const name in now) input[name] ||= now[name] && !this.padWas[name];
      input.jumpHeld ||= now.jump;
      this.padWas = now;
      this.pad = pad;
    }
    else this.pad = null;
    if (this.pointing && this.armed) {
      input.aimX = this.pointX * this.canvas.clientWidth / this.canvas.clientHeight;
      input.aimY = this.pointY;
      if (this.pointToss) {
        input.lookX += edgeTurn(this.pointX);
        input.lookY += edgeTurn(this.pointY);
      }
    }
    input.moveX = clamp(input.moveX, -1, 1);
    input.moveY = clamp(input.moveY, -1, 1);
    return input;
  }
}
