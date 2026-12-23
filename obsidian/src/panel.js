/* The side panel: the score of the note in front and its tells as a list to work down. */
"use strict";

const { ItemView, setIcon } = require("obsidian");
const { canFix, contextAfter, contextBefore, isTell, plural } = require("./chop");
const { Meter, bandOf } = require("./meter");
const { addChoices, fixable, maker } = require("./popover");
const { BANDS, CLEAN, partWords, summarize } = require("./score");
const { INVISIBLE, clip, swap } = require("./tell");

// PANEL is the type the app knows the view by.
const PANEL = "slop-chop-panel";

// AROUND is about how many characters of the note a row shows on each side of a match.
const AROUND = 20;

// MANY is how many of one tell are listed as a single row.
const MANY = 3;

// ABOUT says what the score is, and what it is not.
const ABOUT = "How dense this note is with stock phrasing, from 0 to 100. It can't tell who wrote it.";

// GLINT_MS is how long the glint takes to run along the meter of a note that ends clean.
const GLINT_MS = 600;

// MESSAGES are the panel's words when there is no list to show.
const MESSAGES = {
  none: "Open a note to check it.",
  off: "Checking is off for this note.",
  folder: "This note is in an excluded folder, so it is not checked. You can change that in settings.",
  manual: "Checking as you write is off, because the engine could not start in the background. You can still chop the note.",
  starting: "Starting the engine…",
  checking: "Checking…",
};

// CLOSED are the groups that stay closed until someone opens them.
const CLOSED = new Set(["tidy", "ignored"]);

// sections sorts tells into the groups of the panel, each with its rows in the order of the note. A
// tell that comes up MANY times or more is one row with all its places.
function sections(tells) {
  const live = tells.filter((t) => !t.finding.ignored);
  const groups = [
    { id: "fix", name: "Can fix", tells: live.filter((t) => isTell(t.finding) && canFix(t.finding)) },
    { id: "you", name: "Needs you", tells: live.filter((t) => isTell(t.finding) && !canFix(t.finding)) },
    { id: "tidy", name: "Tidy up", tells: live.filter((t) => !isTell(t.finding)) },
    { id: "ignored", name: "Ignored", tells: tells.filter((t) => t.finding.ignored) },
  ];
  for (const group of groups) {
    const same = new Map();
    for (const tell of group.tells) {
      const key = [group.id, tell.finding.heading, tell.finding.rule, tell.text.toLowerCase()].join("\n");
      if (!same.has(key)) same.set(key, []);
      same.get(key).push(tell);
    }
    group.rows = [...same]
      .flatMap(([key, all]) => (all.length >= MANY ? [{ key, tells: all }] : all.map((t) => ({ key: keyFor(t), tells: [t] }))))
      .sort((a, b) => a.tells[0].from - b.tells[0].from);
  }
  return groups.filter((g) => g.tells.length > 0);
}

// keyFor returns the key of the row of one tell. It changes when the tell is ignored, so the keyboard
// goes on to the next row and does not follow it.
function keyFor({ id, finding }) {
  return finding.ignored ? `ignored ${id}` : String(id);
}

// sentence returns an error as one sentence.
function sentence(text) {
  const line = text.trim().split("\n", 1)[0].replace(/[.\s]*$/, ".");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

// noTells says how a note with no tells is doing, given its habits and how much there is to tidy.
function noTells(habits, tidy) {
  if (habits.length > 0) return "No single phrase to fix. This score comes from habits across the note.";
  if (tidy > 0) return `No tells. ${plural(tidy, "small thing")} to tidy.`;
  return "Nothing to chop. This one reads clean.";
}

// Panel draws the panel into a page element.
class Panel {
  // constructor takes the element, what to follow, and what the buttons for the whole note do: chop,
  // review, and turnOn.
  constructor(root, current, { chop, review, turnOn }) {
    Object.assign(this, { root, current, chop, review, turnOn });
    this.file = null;
    this.actions = null;
    this.open = new Set();
    this.picked = null;
    this.at = null;
    this.about = false;
    this.target = null;
    this.spent = null;
    this.fall = null;
    this.glinted = -Infinity;
    this.dial = null;
    this.result = null;
    this.drawing = false;
    this.letGo = null;
    this.stale = false;
    root.classList.add("slop-chop-panel");
    root.addEventListener("pointerdown", () => this.hold());
    root.addEventListener("keydown", (event) => this.key(event));
    root.addEventListener("focusin", (event) => this.focused(event.target));
    root.addEventListener("focusout", (event) => {
      if (!this.drawing && !root.contains(event.relatedTarget)) this.pick(null);
    });
  }

  // refresh draws what is new, but not under a mouse button that is down. Pressing it makes the
  // panel the active pane, which is news by itself, and a button that is drawn again before the
  // mouse comes up gets no click.
  refresh() {
    if (this.letGo) this.stale = true;
    else this.render();
  }

  // hold keeps the panel as it is until the mouse button is up and its click has landed.
  hold() {
    if (this.letGo) this.letGo();
    const win = this.root.ownerDocument.defaultView;
    const ends = ["pointerup", "pointercancel", "blur"];
    // The note loses the keyboard at the press, and that blur passes by here too.
    const end = (event) => {
      if (event.type === "blur" && event.target !== win) return;
      win.setTimeout(() => this.letGo === letGo && letGo(), 0);
    };
    const letGo = () => {
      for (const name of ends) win.removeEventListener(name, end, true);
      this.letGo = null;
      if (this.stale) this.render();
    };
    for (const name of ends) win.addEventListener(name, end, true);
    this.letGo = letGo;
  }

  // render draws what there is to show now. The place in the list and the scroll stay put.
  render() {
    const { root } = this;
    this.stale = false;
    const state = this.current.state();
    if (state.file !== this.file) {
      this.file = state.file;
      this.open.clear();
      this.at = null;
      this.picked = null;
      this.target = null;
      this.fall = null;
    }
    this.actions = state.actions || null;
    const inside = root.contains(root.ownerDocument.activeElement);
    const was = this.stops().findIndex((el) => el.dataset.key === this.at);
    const { scrollTop } = root;
    const told = this.result && this.result.el.contains(root.ownerDocument.activeElement) && root.ownerDocument.activeElement;
    this.drawing = true;
    this.dial = null;
    root.replaceChildren();
    this.places = new Map();
    this.add = maker(root.ownerDocument);
    if (state.status === "ready") this.drawNote(state);
    else this.drawMessage(state);
    root.scrollTop = scrollTop;
    if (told && root.contains(told)) told.focus();
    else this.settle(inside, was);
    this.drawing = false;
  }

  // settle puts the keyboard back in the list after a redraw: on the row it was on, or on the one
  // that took its place.
  settle(inside, was) {
    const stops = this.stops();
    const same = stops.find((el) => el.dataset.key === this.at);
    const stop = same || stops[Math.min(Math.max(was, 0), stops.length - 1)];
    if (stop) stop.tabIndex = 0;
    if (!inside) return;
    if (stop && this.at !== null) {
      stop.focus();
      this.focused(stop);
      return;
    }
    this.root.tabIndex = -1;
    this.root.focus();
  }

  // drawMessage draws the panel with one sentence in place of the list.
  drawMessage({ status, message, folder, busy, result }) {
    const words = status === "failed" ? sentence(message) : MESSAGES[folder ? "folder" : status];
    this.add(this.root, "p", "slop-chop-message", words);
    if (status === "off" && !folder) this.button(this.root, "Turn on", "mod-cta", this.turnOn);
    if (status === "manual") this.button(this.root, busy || "Chop note", "mod-cta", this.chop).disabled = Boolean(busy);
    if (status === "failed") this.button(this.root, "Try again", "", () => this.current.retry());
    this.drawResult(this.root, result);
  }

  // drawResult shows what the last chop did, with the way back. The same element stays on the page
  // while the list is drawn again, so a screen reader says it once.
  drawResult(parent, result) {
    if (!result) {
      this.result = null;
      return;
    }
    if (!this.result || this.result.of !== result) {
      const el = this.add(parent, "div", "slop-chop-result");
      el.setAttribute("role", "status");
      this.add(el, "p", "", result.message);
      const row = this.add(el, "div", "slop-chop-result-buttons");
      for (const [label, run] of Object.entries(result.does)) this.button(row, label, "slop-chop-link", run);
      this.result = { of: result, el };
    }
    parent.append(this.result.el);
  }

  // turn starts the number on its way when there is a new score, if it is to move at all. A note with a
  // bad part left in it gets no glint.
  turn({ motion, score }, part) {
    const to = score.value;
    if (to === this.target) return;
    const from = this.target === null ? to : this.valueNow();
    const moves = this.target !== null && motion && motion !== this.spent && (to < from || motion.rise);
    this.fall = moves ? { from, to, ms: motion.ms, glint: motion.glint && !part, start: this.clock() } : null;
    if (motion) this.spent = motion;
    this.target = to;
    if (this.fall) this.tick();
  }

  // clock returns the time that motion goes by.
  clock() {
    return this.root.ownerDocument.defaultView.performance.now();
  }

  // valueNow returns the score to show at this moment, quick to leave the old one and slow to settle.
  valueNow() {
    if (!this.fall) return this.target;
    const { from, to, ms, start } = this.fall;
    const part = Math.min(1, (this.clock() - start) / ms);
    return part === 1 ? to : from + (to - from) * (1 - (1 - part) ** 3);
  }

  // tick moves the number and the meter a frame on, in whatever the panel shows now.
  tick() {
    const { fall } = this;
    this.root.ownerDocument.defaultView.requestAnimationFrame(() => {
      if (this.fall !== fall) return;
      const value = this.valueNow();
      this.set(value);
      if (value === fall.to) this.fall = null;
      else this.tick();
    });
  }

  // set writes a score on the number, the meter, and the pill.
  set(value) {
    if (!this.dial) return;
    const { number, meter, pill, words, running } = this.dial;
    const shown = Math.round(value);
    const band = bandOf(shown);
    if (this.fall && this.fall.glint && this.fall.from >= CLEAN && this.target < CLEAN && band === "low") {
      this.fall.glint = false;
      this.glinted = this.clock();
    }
    number.textContent = String(shown);
    pill.className = `slop-chop-band slop-chop-pill in-${band}`;
    pill.textContent = band === bandOf(this.target) ? words : BANDS[band];
    meter.set(value);
    meter.el.classList.toggle("is-checking", running);
    const since = this.clock() - this.glinted;
    meter.el.classList.toggle("is-glinting", since < GLINT_MS);
    meter.el.style.setProperty("--slop-chop-since", `${-Math.round(since)}ms`);
  }

  // drawNote draws the score and the list.
  drawNote(state) {
    const { add, root } = this;
    const groups = sections(state.tells);
    const { band, short, count, tells, ignored, habits, part } = summarize(state);
    const head = add(root, "div", "slop-chop-head");
    const score = add(head, "div", state.running ? "slop-chop-score is-checking" : "slop-chop-score");
    if (short) {
      add(score, "span", "slop-chop-band", "Too short to score.");
    } else {
      this.turn(state, part);
      const number = add(score, "span", "slop-chop-value");
      const pill = add(score, "span", "");
      const meter = new Meter(head, "panel").say(state.score.value, band);
      this.dial = { number, meter, pill, words: band, running: state.running };
      this.set(this.valueNow());
    }
    if (part) {
      const says = add(head, "p", "slop-chop-count", `${partWords(part.value)}. `);
      this.button(says, "Show it", "slop-chop-link", () => this.actions.showPart(part));
    }
    this.drawAbout(head, score);
    const line = add(head, "p", "slop-chop-count", `${tells} in ${plural(state.score.words, "word")}`);
    if (ignored > 0) {
      line.append(", ");
      this.button(line, `${ignored} ignored`, "slop-chop-link", () => this.show("ignored"));
    }
    if (state.unknown) {
      add(head, "p", "slop-chop-count", `There is no preset named “${clip(state.unknown)}”, so this note uses your settings.`);
    }
    this.drawResult(head, state.result);
    this.drawChop(head, state.tells, state.busy);
    const tidy = groups.find((g) => g.id === "tidy");
    if (count === 0 && !short) add(root, "p", "slop-chop-message", noTells(habits, tidy ? tidy.tells.length : 0));
    const text = state.text();
    const drawAll = (of) => groups.filter((g) => CLOSED.has(g.id) === of).forEach((g) => this.drawGroup(g, text));
    drawAll(false);
    if (habits.length > 0) this.drawHabits(habits);
    drawAll(true);
  }

  // drawHabits lists what holds the score up besides single tells. There is nothing to press.
  drawHabits(habits) {
    const section = this.add(this.root, "section", "slop-chop-group");
    this.add(section, "h6", "slop-chop-group-name", "Habits");
    const list = this.add(section, "ul", "slop-chop-rows");
    for (const habit of habits) this.add(list, "li", "slop-chop-habit", habit);
  }

  // drawAbout adds the button that says what the score is. The words also show in place, since a
  // finger has no hover.
  drawAbout(head, score) {
    const info = this.button(score, "", "clickable-icon slop-chop-about", () => {
      this.about = !this.about;
      this.render();
    });
    setIcon(info, "info");
    info.setAttribute("aria-label", ABOUT);
    info.setAttribute("aria-expanded", String(this.about));
    if (this.about) this.add(head, "p", "slop-chop-count", ABOUT);
  }

  // drawChop adds the button that chops the note, with how many tells that fixes, and the one that
  // shows the changes first. A note with only cleanup left has that counted. busy is the label while
  // a chop is under way.
  drawChop(head, tells, busy) {
    const ready = tells.filter((t) => canFix(t.finding) && !t.finding.ignored);
    const count = ready.filter((t) => isTell(t.finding)).length;
    const tidy = ready.length - count;
    const label = busy ? busy : count > 0 ? `Chop ${count}` : tidy > 0 ? `Tidy ${tidy}` : "Chop note";
    const also = count > 0 && tidy > 0 ? `. Also tidies ${plural(tidy, "spot")}.` : "";
    const row = this.add(head, "div", "slop-chop-main");
    const button = this.button(row, label, "mod-cta", this.chop);
    // The app shows a label as a tooltip, and one that only repeats the button would lie over the result.
    if (ready.length > 0 && !busy) button.setAttribute("aria-label", `Chop note: ${label}${also}`);
    const review = this.button(row, "Review", "", this.review);
    review.setAttribute("aria-label", "Review and chop note");
    button.disabled = review.disabled = Boolean(busy) || ready.length === 0;
  }

  // drawGroup adds one group. Cleanup and ignored tells stay closed until someone opens them.
  drawGroup({ id, name, tells, rows }, text) {
    const section = this.add(this.root, "section", "slop-chop-group");
    const closed = CLOSED.has(id) && !this.open.has(id);
    const title = this.add(section, "h6", "slop-chop-group-name");
    const label = `${name} ${tells.length}`;
    if (CLOSED.has(id)) this.stop(title, id, label, !closed, () => this.toggle(id));
    else title.textContent = label;
    if (closed) return;
    const list = this.add(section, "ul", "slop-chop-rows");
    for (const row of rows) this.drawRow(list, row, text);
  }

  // drawRow adds a row for one tell, or for the many places of one.
  drawRow(list, { key, tells }, text) {
    const item = this.add(list, "li", "");
    const [tell] = tells;
    const open = this.open.has(key);
    const many = tells.length > 1;
    const run = () => {
      this.toggle(key);
      if (!many && this.open.has(key)) this.actions.jump(tell);
    };
    const row = this.stop(item, key, "", open, run, "slop-chop-row");
    this.drawMatch(row, tell, text, many);
    if (many) this.add(row, "span", "slop-chop-tag", `${tells.length} places`);
    if (tell.finding.heading) this.add(row, "span", "slop-chop-tag", "Heading");
    this.places.set(key, tells);
    if (!open) return;
    const detail = this.add(item, "div", "slop-chop-detail");
    detail.dataset.of = key;
    addChoices(this.add, detail, tells, this.actions);
    if (!many) return;
    const inner = this.add(item, "ul", "slop-chop-rows");
    for (const one of tells) this.drawRow(inner, { key: keyFor(one), tells: [one] }, text);
  }

  // drawMatch writes a match with a few words around it and what a fix makes of it. A row for many
  // places has no one place to show words from.
  drawMatch(row, { finding, from, to, text: was }, text, many) {
    const { add } = this;
    const shown = INVISIBLE.test(was) ? "invisible character" : was.trim() ? clip(was) : was;
    if (!many) add(row, "span", "slop-chop-around", contextBefore(text, from, AROUND));
    add(row, "span", "slop-chop-match", shown);
    if (!many) add(row, "span", "slop-chop-around", contextAfter(text, to, AROUND));
    const { replacement } = swap(finding);
    if (replacement === undefined || !isTell(finding)) return;
    add(row, "span", "slop-chop-to", replacement.trim() ? ` → ${clip(replacement)}` : " → cut");
  }

  // button adds a plain button.
  button(parent, label, className, run) {
    const el = this.add(parent, "button", className, label);
    el.type = "button";
    el.addEventListener("click", () => run());
    return el;
  }

  // stop adds a button that the arrow keys stop at. Only one of them is in the tab order.
  stop(parent, key, label, open, run, className = "slop-chop-row slop-chop-toggle") {
    const el = this.button(parent, label, className, run);
    el.dataset.key = key;
    el.tabIndex = -1;
    el.setAttribute("aria-expanded", String(open));
    return el;
  }

  // stops returns the buttons the arrow keys stop at, in order.
  stops() {
    return [...this.root.querySelectorAll("[data-key]")];
  }

  // toggle opens or closes a row.
  toggle(key) {
    this.at = key;
    if (!this.open.delete(key)) this.open.add(key);
    this.render();
  }

  // show opens a group and takes the keyboard to it.
  show(id) {
    this.at = id;
    this.open.add(id);
    this.render();
    this.stops().find((el) => el.dataset.key === id)?.focus();
  }

  // keyOf returns the key of the row that holds a page element, or undefined.
  keyOf(target) {
    const el = target.closest("[data-key], [data-of]");
    return el ? el.dataset.key || el.dataset.of : undefined;
  }

  // focused hears where the keyboard is, and tints that tell in the note.
  focused(target) {
    const key = this.keyOf(target);
    if (key === undefined) return;
    this.at = key;
    for (const el of this.stops()) el.tabIndex = el.dataset.key === key ? 0 : -1;
    const tells = this.places.get(key) || [];
    this.pick(tells.length === 1 ? tells[0] : null);
  }

  // pick tints a tell in the note, or none.
  pick(tell) {
    const id = tell && tell.id;
    if (id === this.picked || !this.actions) return;
    this.picked = id;
    this.actions.pick(tell);
  }

  // key works the list from the keyboard. Enter is the button's own.
  key(event) {
    if (event.ctrlKey || event.metaKey || event.altKey || !this.actions) return;
    const stops = this.stops();
    const at = stops.findIndex((el) => el.dataset.key === this.keyOf(event.target));
    const tells = this.places.get(this.keyOf(event.target));
    const ready = tells && !tells[0].finding.ignored;
    const go = (to) => stops[Math.max(0, Math.min(to, stops.length - 1))]?.focus();
    const keys = {
      ArrowDown: () => go(at + 1),
      ArrowUp: () => go(at - 1),
      Escape: () => this.actions.focus(),
      f: () => ready && fixable(tells) && this.actions.fix(tells),
      i: () => ready && this.actions.ignore(tells),
    };
    const run = keys[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!run) return;
    event.preventDefault();
    run();
  }

  // close takes the tint out of the note.
  close() {
    this.pick(null);
    this.stale = false;
    if (this.letGo) this.letGo();
    this.root.replaceChildren();
  }
}

// PanelView is the panel as the app's sidebar holds it.
class PanelView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType() {
    return PANEL;
  }

  getDisplayText() {
    return "slop-chop";
  }

  getIcon() {
    return "scissors";
  }

  // onOpen draws the panel and keeps it current.
  async onOpen() {
    const { current } = this.plugin;
    this.panel = new Panel(this.contentEl, current, {
      chop: () => this.plugin.chopNote(current.view),
      review: () => this.plugin.chopNote(current.view, true),
      turnOn: () => this.plugin.setChecking(current.view.file, true),
    });
    this.stop = current.listen(() => this.panel.refresh());
  }

  // onClose stops following the note.
  async onClose() {
    if (this.stop) this.stop();
    if (this.panel) this.panel.close();
  }
}

// openPanel shows the panel in the right sidebar, opening it if it is not there yet.
async function openPanel({ workspace }) {
  let [leaf] = workspace.getLeavesOfType(PANEL);
  if (!leaf) {
    leaf = workspace.getRightLeaf(false);
    if (!leaf) return;
    await leaf.setViewState({ type: PANEL, active: true });
  }
  await workspace.revealLeaf(leaf);
}

// panelShown reports whether the panel can be seen.
function panelShown({ workspace }) {
  return workspace.getLeavesOfType(PANEL).some(({ view }) => view.contentEl && view.contentEl.offsetParent !== null && view.contentEl.clientWidth > 0);
}

module.exports = { PANEL, PanelView, openPanel, panelShown, sections };
