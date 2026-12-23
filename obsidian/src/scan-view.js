/* The vault scan as a tab: every scored note, highest first, with a filter and a folder picker. */
"use strict";

const { ItemView, Keymap, Notice } = require("obsidian");
const { CHOPPED } = require("./batch");
const { Meter } = require("./meter");
const { maker } = require("./popover");
const { partWords } = require("./score");

// SCAN is the type the app knows the view by.
const SCAN = "slop-chop-scan";

// PAGE is how many rows are drawn at a time. More come as the list is scrolled.
const PAGE = 200;

// REDRAW_MS is the least time between two redraws of the list during a scan.
const REDRAW_MS = 1000;

// MOST is how many notes can be chopped at one time, and WORST how many the button picks.
const MOST = 25;
const WORST = 10;

// FALL_MS is how long a score takes to fall to a new one.
const FALL_MS = 500;

// COLUMNS are the headings of the list, after the one of the checkboxes.
const COLUMNS = ["Note", "Score", "Can fix", "Tells", "Words", "Last changed"];

// number returns a count the way the reader's language writes it.
const number = (n) => n.toLocaleString();

// notes returns a count of notes in words.
const notes = (n) => `${number(n)} ${n === 1 ? "note" : "notes"}`;

// summary says what the list holds, what was left out of it, and what still needs a scan.
function summary({ rows, short, long, failed, waiting, outdated }, shown) {
  const is = (n) => (n === 1 ? "is" : "are");
  const lines = [shown === rows.length ? `${notes(shown)}.` : `${number(shown)} of ${notes(rows.length)}.`];
  if (short > 0) lines.push(`${number(short)} under 25 words ${is(short)} left out.`);
  if (long > 0) lines.push(`${number(long)} ${is(long)} too long to scan.`);
  if (failed > 0) lines.push(`${number(failed)} could not be checked.`);
  if (waiting > 0) lines.push(`${number(waiting)} ${is(waiting)} new or changed and not scanned yet.`);
  if (outdated > 0) lines.push(`Your settings or the rules changed, so ${notes(outdated)} need${outdated === 1 ? "s" : ""} a new scan.`);
  return lines.join(" ");
}

// foldersIn returns every folder that holds one of the paths, at any depth, in order.
function foldersIn(paths) {
  const folders = new Set();
  for (const path of paths) {
    for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) folders.add(path.slice(0, at));
  }
  return [...folders].sort((a, b) => a.localeCompare(b));
}

// ScanRow is the row of one note. It stays the same element while its numbers change, so a score can fall
// in it. on has open, which hears a click, and pick, which hears a click on the checkbox.
class ScanRow {
  constructor(add, body, path, on) {
    this.add = add;
    this.el = add(body, "tr", "");
    this.box = add(add(add(this.el, "td", "slop-chop-scan-pick"), "label", ""), "input", "");
    this.box.type = "checkbox";
    this.box.addEventListener("click", (event) => on.pick(this.file, this.box.checked, event.shiftKey));
    this.box.parentElement.addEventListener("click", (event) => event.stopPropagation());
    this.note = add(this.el, "td", "slop-chop-scan-note");
    this.button = add(this.note, "button", "slop-chop-link");
    this.button.type = "button";
    this.button.dataset.path = path;
    this.folder = add(this.note, "span", "slop-chop-scan-folder");
    this.problem = add(this.note, "span", "slop-chop-problem");
    const scored = add(this.el, "td", "slop-chop-scan-number");
    this.meter = new Meter(scored, "row");
    this.was = add(scored, "span", "slop-chop-scan-was");
    this.score = add(scored, "span", "slop-chop-scan-score");
    this.part = add(scored, "span", "slop-chop-scan-part");
    this.part.setAttribute("role", "img");
    this.numbers = COLUMNS.slice(2, 5).map(() => add(this.el, "td", "slop-chop-scan-number"));
    this.date = add(this.el, "td", "slop-chop-scan-date");
    this.el.addEventListener("click", (event) => on.open(this.file, event));
    this.target = null;
    this.fall = null;
  }

  // update writes the numbers of the note. moves reports whether its score may fall to a new one.
  update({ file, score, fixable, tells, words, worst, mtime }, date, moves) {
    this.file = file;
    this.button.textContent = file.basename;
    this.box.setAttribute("aria-label", `Pick ${file.basename}`);
    this.folder.textContent = file.path.slice(0, Math.max(0, file.path.lastIndexOf("/")));
    [fixable, tells, words].forEach((n, i) => (this.numbers[i].textContent = number(n)));
    this.date.textContent = date(mtime);
    this.part.classList.toggle("is-shown", worst > 0);
    this.part.setAttribute("aria-label", worst > 0 ? partWords(worst) : "");
    if (score === this.target) return;
    const from = this.target === null ? score : this.valueNow();
    this.target = score;
    this.fall = moves && from !== score ? { from, start: this.clock() } : null;
    if (this.fall) this.tick();
    else this.set(score);
  }

  // mark shows whether the note is picked, whether it can be, and what a vault chop did to it.
  mark({ picked, can, item }) {
    this.box.checked = picked;
    this.box.disabled = !can;
    this.el.classList.toggle("is-picked", picked);
    this.was.textContent = item && item.state === CHOPPED ? `${item.made.before} → ` : "";
    this.problem.textContent = (item && item.problem) || "";
  }

  // clock returns the time that motion goes by.
  clock() {
    return this.el.ownerDocument.defaultView.performance.now();
  }

  // valueNow returns the score to show at this moment, quick to leave the old one and slow to settle.
  valueNow() {
    if (!this.fall) return this.target;
    const part = Math.min(1, (this.clock() - this.fall.start) / FALL_MS);
    return part === 1 ? this.target : this.fall.from + (this.target - this.fall.from) * (1 - (1 - part) ** 3);
  }

  // tick moves the score a frame on.
  tick() {
    const { fall } = this;
    this.el.ownerDocument.defaultView.requestAnimationFrame(() => {
      if (this.fall !== fall) return;
      const value = this.valueNow();
      this.set(value);
      if (value === this.target) this.fall = null;
      else this.tick();
    });
  }

  // set writes a score on the number and the meter.
  set(value) {
    this.meter.set(value);
    this.score.textContent = number(Math.round(value));
  }
}

// ScanList draws the results into a page element. on has open, which is called with a file and the event
// that asked for it, start, which starts a scan, and moves, which reports whether a window shows motion.
class ScanList {
  constructor(root, scan, vault, on) {
    Object.assign(this, { root, scan, vault, on });
    this.add = maker(root.ownerDocument);
    this.dates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
    this.folders = null;
    this.limit = PAGE;
    this.found = [];
    this.drawn = 0;
    this.rows = new Map();
    this.picks = new Set();
    this.from = null;
    this.order = null;
    root.classList.add("slop-chop-scan");
    this.build();
    root.addEventListener("scroll", () => {
      if (root.scrollTop + 2 * root.clientHeight >= root.scrollHeight) this.more();
    });
  }

  // build adds the parts that stay: the controls, the line about the scan, and the empty list.
  build() {
    const { add, root } = this;
    const bar = add(root, "div", "slop-chop-scan-bar");
    this.filter = add(bar, "input", "");
    this.filter.type = "search";
    this.filter.placeholder = "Filter notes";
    this.filter.setAttribute("aria-label", "Filter notes");
    this.filter.addEventListener("input", () => this.narrow());
    this.folder = add(bar, "select", "dropdown");
    this.folder.setAttribute("aria-label", "Folder");
    this.folder.addEventListener("change", () => this.narrow());
    this.button = add(bar, "button", "mod-cta");
    this.button.type = "button";
    this.button.addEventListener("click", () => (this.scan.busy ? this.scan.cancel() : this.on.start()));
    this.worst = add(bar, "button", "", `Pick worst ${WORST}`);
    this.worst.type = "button";
    this.worst.addEventListener("click", () => this.pick(this.pickable().slice(0, WORST), true));
    this.progress = add(root, "p", "slop-chop-status");
    this.line = add(root, "p", "slop-chop-status");
    this.line.setAttribute("role", "status");
    this.top = add(root, "div", "slop-chop-vault-bar");
    this.top.hidden = true;
    this.says = add(this.top, "span", "slop-chop-vault-says");
    this.says.setAttribute("role", "status");
    this.does = add(this.top, "span", "slop-chop-vault-does");
    this.table = add(root, "table", "slop-chop-scan-table");
    const head = add(add(this.table, "thead", ""), "tr", "");
    const first = add(head, "th", "slop-chop-scan-pick");
    first.scope = "col";
    this.every = add(add(first, "label", ""), "input", "");
    this.every.type = "checkbox";
    this.every.setAttribute("aria-label", "Pick every note shown");
    this.every.addEventListener("click", () => this.pick(this.pickable(), !this.pickable().some((row) => this.picks.has(row.file.path))));
    for (const name of COLUMNS) {
      const cell = add(head, "th", "", name);
      cell.scope = "col";
      if (name === "Score") cell.setAttribute("aria-sort", "descending");
    }
    this.body = add(this.table, "tbody", "");
    // Rows do not move under a pointer about to click one.
    this.body.addEventListener("pointerleave", () => this.scan.busy && this.render());
  }

  // render draws what changed. During a scan the list follows once a second.
  render(now = false) {
    const { busy, done, problem, total } = this.scan;
    this.button.textContent = busy ? "Cancel" : problem ? "Try again" : this.scan.entries.size > 0 ? "Scan again" : "Scan vault";
    this.button.classList.toggle("mod-cta", !busy && this.picks.size === 0);
    this.button.disabled = this.vault.isBusy();
    const checking = total > 0 ? `Checking ${number(Math.min(done + 1, total))} of ${number(total)}` : "Checking…";
    this.progress.textContent = busy ? checking : problem ? problem.message || String(problem) : "";
    const held = this.found.length > 0 && this.body.matches(":hover");
    if (!now && busy && this.drawn > 0 && (held || Date.now() - this.drawn < REDRAW_MS)) return;
    this.drawn = Date.now();
    this.settle();
    this.drawFolders();
    this.drawRows();
  }

  // settle takes the results as they are now. From the start of a vault chop until someone is done with it
  // the notes stay in the order they had.
  settle() {
    const { vault } = this;
    const holds = vault.holds();
    if (holds && !this.order) this.order = new Map((this.state ? this.state.rows : []).map((row, i) => [row.file.path, i]));
    if (!holds) this.order = null;
    this.state = this.scan.state((path) => Boolean(vault.itemAt(path)));
    if (holds) {
      const at = ({ file }) => this.order.get(file.path) ?? Infinity;
      this.state.rows.sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
      this.picks.clear();
      return;
    }
    const can = new Set(this.state.rows.filter((row) => row.fixable > 0).map((row) => row.file.path));
    for (const path of this.picks) if (!can.has(path)) this.picks.delete(path);
  }

  // pickable returns the notes of the list that a chop could change.
  pickable() {
    return this.vault.holds() ? [] : this.found.filter((row) => row.fixable > 0);
  }

  // pick picks notes or lets them go, up to the limit.
  pick(rows, on) {
    for (const { file } of rows) {
      if (!on) this.picks.delete(file.path);
      else if (this.picks.size < MOST) this.picks.add(file.path);
    }
    this.drawPicks();
  }

  // pickOne hears a click on a checkbox. With shift it does the same to every note since the last one.
  pickOne(file, on, shift) {
    const at = this.found.findIndex((row) => row.file.path === file.path);
    const from = shift ? this.found.findIndex((row) => row.file.path === this.from) : -1;
    const run = this.found.slice(from < 0 ? at : Math.min(from, at), Math.max(from, at) + 1);
    this.from = file.path;
    this.pick(run.filter((row) => row.fixable > 0), on);
  }

  // drawPicks shows what is picked in the rows, the header, and the bar.
  drawPicks() {
    const { picks, vault } = this;
    const full = picks.size >= MOST;
    const holds = vault.holds();
    for (const { file, fixable } of this.found.slice(0, this.limit)) {
      const picked = picks.has(file.path);
      this.rows.get(file.path).mark({ picked, can: !holds && fixable > 0 && (picked || !full), item: vault.itemAt(file.path) });
    }
    const shown = this.pickable();
    const some = shown.filter((row) => picks.has(row.file.path)).length;
    this.every.disabled = shown.length === 0 || (full && some === 0);
    this.every.checked = some > 0 && (some === shown.length || full);
    this.every.indeterminate = some > 0 && !this.every.checked;
    this.worst.disabled = shown.length === 0 || full;
    this.table.classList.toggle("is-held", holds);
    this.button.classList.toggle("mod-cta", !this.scan.busy && picks.size === 0);
    this.drawBar(some);
  }

  // drawBar writes the bar at the top: the picks, or what the vault chop has to say.
  drawBar(shown) {
    const { picks, vault } = this;
    let bar = vault.bar();
    if (picks.size > 0) {
      const away = picks.size - shown;
      const lines = [`${notes(picks.size)} picked${away > 0 ? `, ${number(away)} not shown` : ""}`];
      if (picks.size >= MOST) lines.push(`${MOST} is the most at one time, so you can read what changes.`);
      const files = () => this.state.rows.filter((row) => picks.has(row.file.path)).map((row) => row.file);
      bar = { text: lines.join(". "), does: { "Review and chop": () => vault.review(files()), Clear: () => this.pick([...picks].map((path) => ({ file: { path } })), false) } };
    }
    this.top.hidden = !bar;
    if (bar && this.says.textContent !== bar.text) this.says.textContent = bar.text;
    this.actions = bar ? bar.does : {};
    const labels = Object.keys(this.actions);
    if (labels.join("\n") !== this.labels) {
      this.labels = labels.join("\n");
      const had = this.does.contains(this.root.ownerDocument.activeElement);
      this.does.replaceChildren();
      for (const label of labels) {
        const el = this.add(this.does, "button", label === "Review and chop" ? "mod-cta" : "", label);
        el.type = "button";
        el.addEventListener("click", () => this.actions[label]());
      }
      if (had) this.does.querySelector("button")?.focus();
    }
    this.table.style.setProperty("--slop-chop-bar", `${this.top.offsetHeight || 0}px`);
  }

  // drawFolders fills the folder picker, only when the folders changed, since that closes its menu.
  drawFolders() {
    const { value } = this.folder;
    const folders = foldersIn(this.state.rows.map(({ file }) => file.path));
    if (value && !folders.includes(value)) folders.unshift(value);
    const names = folders.join("\n");
    if (names === this.folders) return;
    this.folders = names;
    this.folder.replaceChildren();
    this.add(this.folder, "option", "", "All folders").value = "";
    for (const path of folders) this.add(this.folder, "option", "", path).value = path;
    this.folder.value = value;
  }

  // narrow draws the list again for another filter or folder, from the top.
  narrow() {
    this.limit = PAGE;
    this.root.scrollTop = 0;
    this.drawRows();
  }

  // drawRows draws the notes that pass the filter. The keyboard stays on the note it was on.
  drawRows() {
    const { body, root, state } = this;
    const words = this.filter.value.trim().toLowerCase();
    const folder = this.folder.value;
    this.found = state.rows.filter(
      ({ file: { path } }) => path.toLowerCase().includes(words) && (!folder || path.startsWith(folder + "/")),
    );
    const { activeElement } = root.ownerDocument;
    const { scrollTop } = root;
    const drawn = this.found.slice(0, this.limit).map((row) => this.drawRow(row));
    const paths = new Set(this.found.slice(0, this.limit).map((row) => row.file.path));
    for (const path of this.rows.keys()) if (!paths.has(path)) this.rows.delete(path);
    // Rows that are in place already are left there, with the keyboard on them.
    if (drawn.length !== body.children.length || drawn.some((el, i) => body.children[i] !== el)) {
      const had = body.contains(activeElement);
      body.replaceChildren(...drawn);
      root.scrollTop = scrollTop;
      if (had && body.contains(activeElement)) activeElement.focus();
    }
    this.table.hidden = this.found.length === 0;
    this.line.textContent = this.words();
    this.drawPicks();
  }

  // words returns the line above the list.
  words() {
    const { found, scan, state } = this;
    if (!scan.loaded) return "";
    if (state.rows.length === 0 && scan.entries.size === 0) {
      return scan.busy || scan.problem ? "" : "A scan ranks your notes by how dense they are with stock phrasing. It changes none of them.";
    }
    // What still waits is what the scan is working through.
    const line = summary(scan.busy ? { ...state, waiting: 0, outdated: 0 } : state, found.length);
    return state.rows.length > 0 && found.length === 0 ? `No note matches. ${line}` : line;
  }

  // more draws the next rows.
  more() {
    const next = this.found.slice(this.limit, this.limit + PAGE);
    this.limit += next.length;
    if (next.length === 0) return;
    this.body.append(...next.map((row) => this.drawRow(row)));
    this.drawPicks();
  }

  // drawRow brings the row of one note up to date, a new one if it has none, and returns its element. The
  // name is the button, and a click anywhere on the row but the checkbox counts.
  drawRow(result) {
    const { path } = result.file;
    let row = this.rows.get(path);
    if (!row) {
      const pick = (file, on, shift) => this.pickOne(file, on, shift);
      row = new ScanRow(this.add, this.body, path, { open: this.on.open, pick });
      this.rows.set(path, row);
    }
    const item = this.vault.itemAt(path);
    const moves = Boolean(item) && this.on.moves(this.root.ownerDocument.defaultView);
    row.update(result, (time) => this.dates.format(time), moves);
    return row.el;
  }
}

// ScanView is the list as a tab of the app holds it.
class ScanView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    // A note clicked in the file list opens beside the results, not over them.
    this.navigation = false;
    this.opened = null;
  }

  getViewType() {
    return SCAN;
  }

  getDisplayText() {
    return "Vault scan";
  }

  getIcon() {
    return "scissors";
  }

  // onOpen shows the saved results. A tab the app brings back at startup scans nothing by itself.
  async onOpen() {
    const { scan, vault } = this.plugin;
    this.list = new ScanList(this.contentEl, scan, vault, {
      open: (file, event) => this.openNote(file, event),
      start: () => this.plugin.startScan(),
      moves: (win) => this.plugin.moves(win),
    });
    const stops = [scan.listen(() => this.list.render()), vault.listen(() => this.list.render(true))];
    this.stop = () => stops.forEach((stop) => stop());
    this.list.render();
    // The app may still be starting, and the engine must not slow that.
    this.app.workspace.onLayoutReady(() =>
      // The scan itself says what is wrong with the engine.
      scan.prepare().catch(() => {}).then(() => scan.notify()),
    );
  }

  // onClose stops following the scan, which goes on.
  async onClose() {
    if (this.stop) this.stop();
    this.contentEl.replaceChildren();
  }

  // openNote opens a note with the panel beside it: where it is open already, else in the tab the last
  // row went to if that still shows it, else in a new tab.
  async openNote(file, event) {
    const { workspace } = this.app;
    const pathIn = (leaf) => leaf.getViewState().state?.file;
    const leaves = workspace.getLeavesOfType("markdown");
    const wanted = Keymap.isModEvent(event);
    const { opened } = this;
    const showing = !wanted && leaves.find((leaf) => pathIn(leaf) === file.path);
    try {
      if (showing) {
        workspace.setActiveLeaf(showing, { focus: true });
      } else {
        const reuse = !wanted && opened && leaves.includes(opened.leaf) && pathIn(opened.leaf) === opened.file.path;
        const leaf = reuse && !opened.leaf.getViewState().pinned ? opened.leaf : workspace.getLeaf(wanted || "tab");
        await leaf.openFile(file);
        this.opened = { leaf, file };
      }
      await this.plugin.openPanel();
    } catch (err) {
      new Notice(`Could not open “${file.basename}”: ${(err && err.message) || err}`);
    }
  }
}

// openScan shows the scan in a tab of the main area, opening one if there is none.
async function openScan({ workspace }) {
  let [leaf] = workspace.getLeavesOfType(SCAN);
  if (!leaf) {
    leaf = workspace.getLeaf("tab");
    await leaf.setViewState({ type: SCAN, active: true });
  }
  await workspace.revealLeaf(leaf);
}

module.exports = { SCAN, ScanView, foldersIn, openScan, summary };
