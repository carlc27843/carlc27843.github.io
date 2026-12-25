// Decides how finely to draw, so that the game keeps up with 60 frames a second.
// The time between frames is the only thing that every browser tells truly, so it goes by that alone.

// From the finest to the coarsest: how many pixels, as a scale of the height, and how many dabs.
// On a tablet most of the time goes on pixels, so those give way sooner.
const kSteps = [[1, 1], [0.9, 0.95], [0.8, 0.88], [0.72, 0.8], [0.64, 0.7], [0.56, 0.6]];
const kLate = 18.5, kSettle = 700, kPatience = 10000, kMostPatience = 160000; // milliseconds

export class Pace {
  at = 0;                // which step
  usual = 1000 / 60;     // the time between frames, on average
  since = 0;             // time since the last change
  patience = kPatience;  // how long all must go well before it tries a finer step
  tried = false;         // whether the last change was such a try
  from = null;           // where it began to come down, and how late frames were then
  stuck = null;          // how late frames are when nothing helps

  get scale() { return kSteps[this.at][0]; }
  get detail() { return kSteps[this.at][1]; }

  // Takes the time since the last frame.
  note(gap) {
    if (gap > 250) return; // the page was out of sight
    this.usual += (gap - this.usual) * 0.06;
    this.since += gap;
    if (this.since < kSettle) return;
    if (this.usual > kLate) this.coarser();
    else {
      this.from = null;
      if (this.at > 0 && this.since > this.patience) { this.tried = true; this.go(this.at - 1); }
      else if (this.tried && this.since > 5000) { this.tried = false; this.patience = kPatience; } // that went well
    }
  }

  coarser() {
    if (this.tried) { this.tried = false; this.patience = Math.min(this.patience * 2, kMostPatience); } // so do not try again soon
    if (this.stuck && this.usual > this.stuck * 0.9 && this.usual < this.stuck * 1.1) return;
    this.stuck = null;
    this.from ??= { at: this.at, usual: this.usual };
    if (this.at < kSteps.length - 1) this.go(this.at + 1);
    else if (this.from.at < this.at && this.usual > this.from.usual * 0.95) {
      // It made no difference. The browser is holding the page back, perhaps to save power, so it may as well look good.
      this.stuck = this.usual;
      this.go(this.from.at);
      this.from = null;
    }
  }

  go(at) { this.at = at; this.since = 0; }
}
