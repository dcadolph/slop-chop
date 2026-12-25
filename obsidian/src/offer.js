/* The small button that offers to chop a paste. It sits under the last pasted words, or at the bottom
   edge of the pane while they are out of sight, and its time runs only while it can be seen. */
"use strict";

const { plural } = require("./chop");

// OFFER_MS is how long the offer can be seen before it goes.
const OFFER_MS = 10000;

// EDGE is how many pixels stay free between the offer and the side of the note, where the strip and the
// scroll bar are.
const EDGE = 24;

// GAP is how far the offer stays from the words, and FLOOR how far from the bottom edge of the pane.
const GAP = 4;
const FLOOR = 8;

// spotFor returns where the top left corner of an offer goes in a pane, or null when it cannot fit. at
// is where the last pasted words are, or null when they are not laid out. text is the left edge of the
// text, and bar is the app's status bar, which lies over the bottom of a pane.
function spotFor({ pane, at, text, bar, width, height }) {
  const across = (x) => Math.max(pane.left, Math.min(x, pane.right - EDGE - width));
  // floor is the lowest place free for an offer that starts at left.
  const floor = (left) => {
    const covers = bar && bar.bottom > bar.top && bar.left < left + width && bar.right > left;
    return covers ? Math.min(pane.bottom, bar.top) : pane.bottom;
  };
  if (width > pane.right - pane.left) return null;
  if (at) {
    const left = across(at.left);
    const low = floor(left);
    if (at.top >= pane.top && at.bottom <= low) {
      if (at.bottom + GAP + height <= low) return { left, top: at.bottom + GAP };
      if (at.top - GAP - height >= pane.top) return { left, top: at.top - GAP - height };
    }
  }
  const left = across(text);
  const top = floor(left) - FLOOR - height;
  return top >= pane.top ? { left, top } : null;
}

// isSame reports whether two places are the same to the eye.
function isSame(a, b) {
  return Boolean(a && b) && Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1;
}

// Offer is the button on show in one editor.
class Offer {
  // constructor takes the view, the counts, where the last pasted words end, what a click on the button
  // does, and what ends the offer.
  constructor(view, { tells, fixes }, { end, take, close }) {
    Object.assign(this, { view, end, close });
    this.page = view.dom.ownerDocument;
    this.spot = null;
    this.isShown = this.isHeld = this.isGone = false;
    this.left = OFFER_MS;
    this.timer = this.since = null;
    this.el = this.draw(tells, fixes, take);
    this.request = { key: this, read: () => this.read(), write: (found) => this.write(found) };
    this.place = () => {
      if (!this.isGone) view.requestMeasure(this.request);
    };
    this.tick = () => this.clock();
    view.scrollDOM.addEventListener("scroll", this.place, { passive: true });
    this.page.addEventListener("visibilitychange", this.tick);
    // What the app puts above the text moves it without a word from the editor.
    const Observer = this.page.defaultView.ResizeObserver;
    if (Observer) {
      this.observer = new Observer(this.place);
      for (const el of [view.scrollDOM, view.scrollDOM.firstElementChild]) this.observer.observe(el);
    }
    view.dom.append(this.el);
    this.place();
  }

  // draw returns the element, out of sight until it has a place.
  draw(tells, fixes, take) {
    const el = this.page.createElement("div");
    el.className = "slop-chop-offer";
    el.setAttribute("role", "status");
    el.style.visibility = "hidden";
    const text = this.page.createElement("span");
    text.textContent = `${plural(tells, "tell")} in what you pasted.`;
    const button = this.page.createElement("button");
    button.type = "button";
    button.className = "mod-cta";
    button.textContent = `Chop ${fixes}`;
    // The keyboard stays in the note.
    el.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", take);
    for (const [name, isHeld] of [["mouseenter", true], ["mouseleave", false]]) {
      el.addEventListener(name, () => {
        this.isHeld = isHeld;
        this.clock();
        this.place();
      });
    }
    el.append(text, button);
    return el;
  }

  // read measures where the offer belongs. isAway says that the pane itself is not on screen.
  read() {
    const { view } = this;
    const box = view.scrollDOM.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return { isAway: true };
    const { innerWidth, innerHeight } = this.page.defaultView;
    const pane = {
      left: Math.max(0, box.left),
      right: Math.min(innerWidth, box.right),
      top: Math.max(0, box.top),
      bottom: Math.min(innerHeight, box.bottom),
    };
    const { width, height } = this.el.getBoundingClientRect();
    const bar = this.page.querySelector(".status-bar");
    const spot = spotFor({
      pane,
      at: view.coordsAtPos(this.end()),
      text: view.contentDOM.getBoundingClientRect().left,
      bar: bar && bar.getBoundingClientRect(),
      width,
      height,
    });
    if (!spot) return { spot };
    // A card on a canvas is drawn at another size than it is laid out.
    const host = view.dom.getBoundingClientRect();
    return { spot: { left: (spot.left - host.left) / (view.scaleX || 1), top: (spot.top - host.top) / (view.scaleY || 1) } };
  }

  // write puts the offer in its place. It never moves under the pointer, and it first shows once two
  // frames in a row agree on the place, since a fresh paste is still being laid out.
  write({ isAway, spot }) {
    if (this.isGone) return;
    if (isAway) {
      // The editor takes no change while it measures.
      window.setTimeout(() => this.isGone || this.close(), 0);
      return;
    }
    if (this.isHeld) return;
    const isSettled = this.isShown || !spot || isSame(spot, this.spot);
    this.spot = spot;
    if (!isSettled) {
      this.page.defaultView.requestAnimationFrame(this.place);
      return;
    }
    this.isShown = Boolean(spot);
    if (spot) Object.assign(this.el.style, { left: `${spot.left}px`, top: `${spot.top}px` });
    this.el.style.visibility = spot ? "" : "hidden";
    this.clock();
  }

  // clock runs the time while the offer can be seen and the pointer is not on it, and holds it otherwise.
  clock() {
    const runs = this.isShown && !this.isHeld && !this.page.hidden && !this.isGone;
    if (runs === (this.timer !== null)) return;
    if (runs) {
      this.since = Date.now();
      this.timer = window.setTimeout(() => this.close(), this.left);
      return;
    }
    window.clearTimeout(this.timer);
    this.timer = null;
    this.left = Math.max(0, this.left - (Date.now() - this.since));
  }

  // remove takes the offer off the page.
  remove() {
    this.isGone = true;
    this.clock();
    if (this.observer) this.observer.disconnect();
    this.view.scrollDOM.removeEventListener("scroll", this.place);
    this.page.removeEventListener("visibilitychange", this.tick);
    this.el.remove();
  }
}

module.exports = { OFFER_MS, Offer, spotFor };
