/* The side panel: the score of the note in front and its tells as a list to work down. */
"use strict";

const { ItemView, setIcon } = require("obsidian");
const { canFix, contextAfter, contextBefore, isTell } = require("./chop");
const { addChoices, maker } = require("./popover");
const { summarize } = require("./score");
const { INVISIBLE, clip, swap } = require("./tell");

// PANEL is the type the app knows the view by.
const PANEL = "slop-chop-panel";

// AROUND is about how many characters of the note a row shows on each side of a match.
const AROUND = 20;

// MANY is how many of one tell are listed as a single row.
const MANY = 3;

// ABOUT says what the score is, and what it is not.
const ABOUT = "How dense this note is with stock phrasing, from 0 to 100. It can't tell who wrote it.";

// MESSAGES are the panel's words when there is no list to show.
const MESSAGES = {
  none: "Open a note to check it.",
  off: "Checking is off for this note.",
  folder: "This note is in an excluded folder, so it is not checked. You can change that in settings.",
  manual: "Checking as you write is off, because the engine could not start in the background. You can still chop the note.",
  starting: "Starting the engine…",
  checking: "Checking…",
};

// sections sorts tells into the groups of the panel, each with its rows in the order of the note. A
// tell that comes up MANY times or more is one row with all its places.
function sections(tells) {
  const groups = [
    { id: "fix", name: "Can fix", tells: tells.filter((t) => isTell(t.finding) && canFix(t.finding)) },
    { id: "you", name: "Needs you", tells: tells.filter((t) => isTell(t.finding) && !canFix(t.finding)) },
    { id: "tidy", name: "Tidy up", tells: tells.filter((t) => !isTell(t.finding)) },
  ];
  for (const group of groups) {
    const same = new Map();
    for (const tell of group.tells) {
      const key = [group.id, tell.finding.heading, tell.finding.rule, tell.text.toLowerCase()].join("\n");
      if (!same.has(key)) same.set(key, []);
      same.get(key).push(tell);
    }
    group.rows = [...same]
      .flatMap(([key, all]) => (all.length >= MANY ? [{ key, tells: all }] : all.map((t) => ({ key: String(t.id), tells: [t] }))))
      .sort((a, b) => a.tells[0].from - b.tells[0].from);
  }
  return groups.filter((g) => g.tells.length > 0);
}

// sentence returns an error as one sentence.
function sentence(text) {
  const line = text.trim().split("\n", 1)[0].replace(/[.\s]*$/, ".");
  return line.charAt(0).toUpperCase() + line.slice(1);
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
    this.drawing = false;
    root.classList.add("slop-chop-panel");
    root.addEventListener("keydown", (event) => this.key(event));
    root.addEventListener("focusin", (event) => this.focused(event.target));
    root.addEventListener("focusout", (event) => {
      if (!this.drawing && !root.contains(event.relatedTarget)) this.pick(null);
    });
  }

  // render draws what there is to show now. The place in the list and the scroll stay put.
  render() {
    const { root } = this;
    const state = this.current.state();
    if (state.file !== this.file) {
      this.file = state.file;
      this.open.clear();
      this.at = null;
      this.picked = null;
    }
    this.actions = state.actions || null;
    const inside = root.contains(root.ownerDocument.activeElement);
    const was = this.stops().findIndex((el) => el.dataset.key === this.at);
    const { scrollTop } = root;
    this.drawing = true;
    root.replaceChildren();
    this.places = new Map();
    this.add = maker(root.ownerDocument);
    if (state.status === "ready") this.drawNote(state);
    else this.drawMessage(state);
    root.scrollTop = scrollTop;
    this.settle(inside, was);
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
  drawMessage({ status, message, folder }) {
    const words = status === "failed" ? sentence(message) : MESSAGES[folder ? "folder" : status];
    this.add(this.root, "p", "slop-chop-message", words);
    if (status === "off" && !folder) this.button(this.root, "Turn on", "mod-cta", this.turnOn);
    if (status === "manual") this.button(this.root, "Chop note", "mod-cta", this.chop);
    if (status === "failed") this.button(this.root, "Try again", "", () => this.current.retry());
  }

  // drawNote draws the score and the list.
  drawNote(state) {
    const { add, root } = this;
    const groups = sections(state.tells);
    const { band, short, count, tells } = summarize(state);
    const head = add(root, "div", "slop-chop-head");
    const score = add(head, "div", state.running ? "slop-chop-score is-checking" : "slop-chop-score");
    if (short) {
      add(score, "span", "slop-chop-band", "Too short to score.");
    } else {
      add(score, "span", "slop-chop-value", String(state.score.value));
      add(score, "span", "slop-chop-band", band);
    }
    this.drawAbout(head, score);
    add(head, "p", "slop-chop-count", `${tells} in ${state.score.words} ${state.score.words === 1 ? "word" : "words"}`);
    if (state.unknown) {
      add(head, "p", "slop-chop-count", `There is no preset named “${clip(state.unknown)}”, so this note uses your settings.`);
    }
    this.drawChop(head, state.tells);
    if (count === 0 && !short && state.band === "low") {
      add(root, "p", "slop-chop-message", groups.length > 0 ? "This one reads clean." : "Nothing to chop. This one reads clean.");
    }
    const text = state.text();
    for (const group of groups) this.drawGroup(group, text);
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
  // shows the changes first. A note with only cleanup left has that counted.
  drawChop(head, tells) {
    const fixable = tells.filter((t) => canFix(t.finding));
    const count = fixable.filter((t) => isTell(t.finding)).length;
    const label = count === 0 && fixable.length > 0 ? `Tidy ${fixable.length}` : `Chop ${count}`;
    const row = this.add(head, "div", "slop-chop-main");
    const button = this.button(row, label, "mod-cta", this.chop);
    button.setAttribute("aria-label", `Chop note: ${label}`);
    const review = this.button(row, "Review", "", this.review);
    review.setAttribute("aria-label", "Review and chop note");
    button.disabled = review.disabled = fixable.length === 0;
  }

  // drawGroup adds one group. Cleanup stays closed until someone opens it.
  drawGroup({ id, name, tells, rows }, text) {
    const section = this.add(this.root, "section", "slop-chop-group");
    const closed = id === "tidy" && !this.open.has(id);
    const title = this.add(section, "h6", "slop-chop-group-name");
    const label = `${name} ${tells.length}`;
    if (id === "tidy") this.stop(title, id, label, !closed, () => this.toggle(id));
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
    if (!many) this.places.set(key, tell);
    if (!open) return;
    if (many) {
      const inner = this.add(item, "ul", "slop-chop-rows");
      for (const one of tells) this.drawRow(inner, { key: String(one.id), tells: [one] }, text);
      return;
    }
    const detail = this.add(item, "div", "slop-chop-detail");
    detail.dataset.of = key;
    addChoices(this.add, detail, tell, this.actions);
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
    this.pick(this.places.get(key) || null);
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
    const tell = this.places.get(this.keyOf(event.target));
    const go = (to) => stops[Math.max(0, Math.min(to, stops.length - 1))]?.focus();
    const keys = {
      ArrowDown: () => go(at + 1),
      ArrowUp: () => go(at - 1),
      Escape: () => this.actions.focus(),
      f: () => tell && tell.finding.replacement !== undefined && this.actions.fix(tell),
      i: () => tell && this.actions.ignore(tell),
    };
    const run = keys[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!run) return;
    event.preventDefault();
    run();
  }

  // close takes the tint out of the note.
  close() {
    this.pick(null);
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
    this.stop = current.listen(() => this.panel.render());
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

module.exports = { PANEL, PanelView, openPanel, sections };
