/* The meter of a score: a bar in three segments, with a gap where one band ends and the next begins,
   so the band shows without any color. */
"use strict";

const { maker } = require("./popover");

// SEGMENTS are the parts of the bar, one for each band of the engine, with where each starts and ends.
const SEGMENTS = [
  { band: "low", from: 0, to: 25 },
  { band: "mid", from: 25, to: 55 },
  { band: "high", from: 55, to: 100 },
];

// bandOf returns the band a score is in.
function bandOf(value) {
  return SEGMENTS.findLast((s) => value >= s.from).band;
}

// filled returns how full each segment is at a score, in percent.
function filled(value) {
  return SEGMENTS.map(({ from, to }) => (100 * (Math.min(Math.max(value, from), to) - from)) / (to - from));
}

// Meter draws the bar into a page element. size is "panel", "status", or "row".
class Meter {
  constructor(parent, size) {
    const add = maker(parent.ownerDocument);
    this.size = size;
    this.el = add(parent, "span", "");
    this.fills = SEGMENTS.map(({ band }) => add(add(this.el, "span", `slop-chop-meter-part is-${band}`), "span", "slop-chop-meter-fill"));
    // Beside a number the bar says nothing new to someone who hears the page.
    this.el.setAttribute("aria-hidden", "true");
  }

  // set fills the bar to a score, in the color of its band.
  set(value) {
    this.el.className = `slop-chop-meter for-${this.size} in-${bandOf(Math.round(value))}${value === 0 ? " is-zero" : ""}`;
    filled(value).forEach((percent, i) => (this.fills[i].style.width = `${percent}%`));
    return this;
  }

  // say names the score for a screen reader, with its band in words.
  say(value, words) {
    const said = { role: "meter", "aria-label": "Slop score", "aria-valuemin": 0, "aria-valuemax": 100 };
    this.el.removeAttribute("aria-hidden");
    for (const [name, is] of Object.entries(said)) this.el.setAttribute(name, String(is));
    this.el.setAttribute("aria-valuenow", String(value));
    this.el.setAttribute("aria-valuetext", `${value} out of 100, ${words}`);
    return this;
  }
}

module.exports = { Meter, bandOf, filled };
