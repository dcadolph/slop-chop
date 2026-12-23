/* The score in the status bar. */
"use strict";

const { Meter } = require("./meter");
const { partWords, summarize } = require("./score");

// StatusBar shows the score of the note in front, and opens the panel on a click.
class StatusBar {
  // constructor takes the status bar item, what to follow, and what a click does.
  constructor(el, current, open) {
    this.el = el;
    this.current = current;
    this.stop = null;
    el.classList.add("mod-clickable");
    el.setAttribute("role", "button");
    el.setAttribute("data-tooltip-position", "top");
    el.addEventListener("click", open);
    el.toggle(false);
  }

  // show turns the item on or off.
  show(on) {
    if (on && !this.stop) this.stop = this.current.listen(() => this.render());
    if (on || !this.stop) return;
    this.stop();
    this.stop = null;
    this.el.toggle(false);
  }

  // render writes the score, or hides the item when there is nothing to say.
  render() {
    const state = this.current.state();
    if (state.status === "off") {
      this.el.setText("Slop off");
      this.el.setAttribute("aria-label", "Checking is off for this note.");
      this.el.toggle(true);
      return;
    }
    if (state.status !== "ready") {
      this.el.toggle(false);
      return;
    }
    const { band, short, count, tells, habits, part } = summarize(state);
    const said = count === 0 && habits.length > 0 ? "No tells, but some habits add to the score" : tells;
    this.el.setText("");
    if (!short) new Meter(this.el, "status").set(state.score.value);
    const { fell } = state;
    const both = fell && fell.after === state.score.value ? `${fell.before} → ` : "";
    this.el.append(short ? tells : `Slop ${both}${state.score.value}`);
    this.el.setAttribute("aria-label", short ? `Too short to score. ${tells}.` : `${band}. ${part ? `${partWords(part.value)}. ` : ""}${said}.`);
    this.el.toggle(!short || count > 0);
  }
}

module.exports = { StatusBar };
