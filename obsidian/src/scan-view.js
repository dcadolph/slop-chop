/* The vault scan as a tab: every scored note, highest first, with a filter and a folder picker. */
"use strict";

const { ItemView, Keymap, Notice } = require("obsidian");
const { Meter } = require("./meter");
const { maker } = require("./popover");

// SCAN is the type the app knows the view by.
const SCAN = "slop-chop-scan";

// PAGE is how many rows are drawn at a time. More come as the list is scrolled.
const PAGE = 200;

// REDRAW_MS is the least time between two redraws of the list during a scan.
const REDRAW_MS = 1000;

// COLUMNS are the headings of the list.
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

// ScanList draws the results into a page element. open is called with a file and the event that
// asked for it.
class ScanList {
  constructor(root, scan, open) {
    Object.assign(this, { root, scan, open });
    this.add = maker(root.ownerDocument);
    this.dates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
    this.folders = null;
    this.limit = PAGE;
    this.found = [];
    this.drawn = 0;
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
    this.button.addEventListener("click", () => (this.scan.busy ? this.scan.cancel() : this.scan.start()));
    this.progress = add(root, "p", "slop-chop-status");
    this.line = add(root, "p", "slop-chop-status");
    this.line.setAttribute("role", "status");
    this.table = add(root, "table", "slop-chop-scan-table");
    const head = add(add(this.table, "thead", ""), "tr", "");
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
  render() {
    const { busy, done, problem, total } = this.scan;
    this.button.textContent = busy ? "Cancel" : problem ? "Try again" : this.scan.entries.size > 0 ? "Scan again" : "Scan vault";
    this.button.classList.toggle("mod-cta", !busy);
    const checking = total > 0 ? `Checking ${number(Math.min(done + 1, total))} of ${number(total)}` : "Checking…";
    this.progress.textContent = busy ? checking : problem ? problem.message || String(problem) : "";
    const held = this.found.length > 0 && this.body.matches(":hover");
    if (busy && this.drawn > 0 && (held || Date.now() - this.drawn < REDRAW_MS)) return;
    this.drawn = Date.now();
    this.state = this.scan.state();
    this.drawFolders();
    this.drawRows();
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
    const at = body.contains(activeElement) ? activeElement.dataset.path : null;
    const { scrollTop } = root;
    body.replaceChildren();
    this.found.slice(0, this.limit).forEach((row) => this.drawRow(row));
    root.scrollTop = scrollTop;
    if (at !== null) [...body.querySelectorAll("button")].find((el) => el.dataset.path === at)?.focus();
    this.table.hidden = this.found.length === 0;
    this.line.textContent = this.words();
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
    next.forEach((row) => this.drawRow(row));
  }

  // drawRow adds the row of one note. The name is the button, and a click anywhere on the row counts.
  drawRow({ file, score, fixable, tells, words, mtime }) {
    const { add } = this;
    const row = add(this.body, "tr", "");
    const name = add(row, "td", "slop-chop-scan-note");
    const button = add(name, "button", "slop-chop-link", file.basename);
    button.type = "button";
    button.dataset.path = file.path;
    const at = file.path.lastIndexOf("/");
    if (at > 0) add(name, "span", "slop-chop-scan-folder", file.path.slice(0, at));
    const scored = add(row, "td", "slop-chop-scan-number");
    new Meter(scored, "row").set(score);
    add(scored, "span", "slop-chop-scan-score", number(score));
    for (const n of [fixable, tells, words]) add(row, "td", "slop-chop-scan-number", number(n));
    add(row, "td", "slop-chop-scan-date", this.dates.format(mtime));
    row.addEventListener("click", (event) => this.open(file, event));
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
    const { scan } = this.plugin;
    this.list = new ScanList(this.contentEl, scan, (file, event) => this.openNote(file, event));
    this.stop = scan.listen(() => this.list.render());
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
