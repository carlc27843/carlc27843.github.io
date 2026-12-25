// Sound and vibration, and the switches for them.
const kRate = 48000; // sj::SoundMixer::kRate

export class Speaker {
  // Make it as soon as the page opens, so that a press while the park loads counts too. The game joins in later.
  constructor() {
    this.on = { music: true, sounds: true, vibration: true };
    for (const name in this.on) try { this.on[name] = localStorage.getItem(name) !== 'off'; } catch {} // private windows may keep nothing
    this.away = false;
    const look = () => { this.away = document.hidden || !document.hasFocus(); this.tell(); };
    addEventListener('blur', look);
    addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    // Browsers keep quiet until the player clicks or presses a key, and a controller does not count.
    // iPads also stop the sound after a call or an alarm.
    for (const kind of ['pointerdown', 'pointerup', 'click', 'touchend', 'keydown']) addEventListener(kind, () => { this.wasHeld = this.held; this.wake(); }, true);
    look();
  }

  tell() { this.game?._snojaiSound(this.on.music, this.on.sounds, this.away); }
  switch(name) {
    this.on[name] = !this.on[name];
    try { localStorage.setItem(name, this.on[name] ? 'on' : 'off'); } catch {}
    this.tell();
  }

  // The browser is holding the sound back until there is a click or a key press.
  get held() { return !this.broken && (this.on.music || this.on.sounds) && this.context?.state !== 'running'; }
  // True for a press that is only there to turn the sound on, so that it does not skip the opening too.
  // That happens once at most, or a browser that never plays any sound would swallow every press.
  spend() {
    if (!this.wasHeld || this.spent) return false;
    return this.spent = true;
  }

  wake() {
    // Without sound the game is still fun, so nothing here may stop it from running.
    const failed = e => { this.broken = true; console.warn('Snojai: sound could not start:', e); };
    if (!this.context) {
      try {
        this.context = new AudioContext({ sampleRate: kRate, latencyHint: 'interactive' });
        this.worklet = this.context.audioWorklet.addModule(new URL('speaker-worklet.js', import.meta.url));
        this.worklet.catch(failed);
        this.connect();
      } catch (e) { return failed(e); }
    }
    if (this.context.state !== 'running') this.context.resume().catch(() => {}); // straight away, while the press still counts
  }
  join(game) {
    this.game = game;
    this.tell();
    this.connect();
  }
  // Once there is both a game and a press.
  connect() {
    if (!this.game || !this.worklet || this.joined) return;
    this.joined = true;
    const { game, context } = this;
    this.worklet.then(() => {
      this.node = new AudioWorkletNode(context, 'snojai-speaker', {
        numberOfInputs: 0, outputChannelCount: [2],
        processorOptions: { memory: game.wasmMemory.buffer, ring: game._snojaiRing(), size: game._snojaiRingSize() },
      });
      this.node.connect(context.destination);
    }).catch(e => { this.broken = true; console.warn('Snojai: sound could not start:', e); });
  }

  // Call once per frame with the controller in use, if any.
  buzz(pad, now) {
    const motor = pad?.vibrationActuator;
    if (!motor?.playEffect) return;
    const f = new Float32Array(this.game.wasmMemory.buffer, this.game._snojaiFeel(), 6), quiet = !this.on.vibration || this.away;
    this.taps ??= [{ until: 0, strength: 0 }, { until: 0, strength: 0 }];
    const level = [0, 1].map(k => {
      const strength = f[k * 2], sharpness = f[k * 2 + 1], tap = this.taps[k], hum = f[4 + k];
      if (strength > 0 && (now >= tap.until || strength >= tap.strength)) { // these motors only know how hard, so a dull thud lasts longer than a sharp click
        tap.strength = strength;
        tap.until = now + 90 - 50 * sharpness;
      }
      return quiet ? 0 : Math.min(1, Math.max(hum, now < tap.until ? tap.strength : 0));
    });
    const was = this.level ?? [0, 0], changed = level.some((v, k) => Math.abs(v - was[k]) > 0.015), any = level[0] + level[1] > 0;
    if (!changed && !(any && now > this.again)) return;
    this.level = level;
    this.again = now + 150;
    // The left motor is the strong one, and the right the weak one. Each effect replaces the one before.
    motor.playEffect('dual-rumble', { startDelay: 0, duration: any ? 250 : 1, strongMagnitude: level[0], weakMagnitude: level[1] })?.catch?.(() => {});
  }
}
