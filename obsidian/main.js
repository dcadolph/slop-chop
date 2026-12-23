/* slop-chop for Obsidian. Chops AI slop from a note or a selection with the same rules
   engine as slop-chop.com, shipped inside main.js as gzipped WebAssembly and run in the
   app. No network: your text never leaves the vault. Besides the notes you chop, it writes only in its
   own folder: its settings, its scan results, and the words the last vault chop replaced, which are
   kept for 7 days so it can be undone. This file is the plugin's entry; `make obsidian` generates engine/, the Go runtime and the engine
   payload as modules, and bundles it all into obsidian/dist/main.js, the file releases
   ship. */
"use strict";

const { Plugin, Notice, MarkdownView, Platform } = require("obsidian");
const { applyChanges } = require("./src/chop");
const { Chopper } = require("./src/chopper");
const { Current } = require("./src/current");
const { Engine } = require("./src/engine");
const { Ignores, hash } = require("./src/ignores");
const { Marker } = require("./src/marker");
const { Note, noteInFront } = require("./src/note");
const { showNotice } = require("./src/notice");
const { lastPaste } = require("./src/paste");
const { PANEL, PanelView, openPanel, panelShown } = require("./src/panel");
const { Scan } = require("./src/scan");
const { SCAN, ScanView, openScan } = require("./src/scan-view");
const { Scope } = require("./src/scope");
const { DEFAULT_SETTINGS, engineSettings } = require("./src/settings");
const { SlopChopSettingTab } = require("./src/settings-tab");
const { Stage } = require("./src/show");
const { StatusBar } = require("./src/status-bar");
const { VaultChop } = require("./src/vault-chop");
const runtime = require("./engine/runtime");
const packed = require("./engine/payload");

// SlopChopPlugin wires the engine to Obsidian.
class SlopChopPlugin extends Plugin {
  // onload registers the panel, commands, and settings. The engine starts once the workspace
  // is up, so it never slows the app's own startup.
  async onload() {
    const saved = await this.loadData();
    this.settings = Object.assign({}, DEFAULT_SETTINGS, { ignored: {}, excluded: [] }, saved);
    this.engine = new Engine({
      runtime,
      packed,
      onFallback: () =>
        new Notice("slop-chop could not start in the background, so underlines are off and chopping a long note may pause the app."),
    });
    this.ignores = new Ignores(this.settings.ignored, () => this.saveData(this.settings));
    this.scope = new Scope(this.app, () => this.settings, async () => (await this.choices()).presets.map((p) => p.name));
    this.stage = new Stage((win) => this.moves(win));
    this.marker = new Marker(this);
    this.registerEditorExtension(this.marker.extension);
    this.current = new Current(this);
    this.chopper = new Chopper(this.app, this.engine, (file) => this.engineSettings(file), this.ignores, () => this.openPanel(), {
      stage: this.stage,
      current: this.current,
      live: this.marker.live,
      panelShown: () => panelShown(this.app),
    });
    this.registerView(PANEL, (leaf) => new PanelView(leaf, this));
    let engineName = "";
    this.scan = new Scan(this, () => (engineName ||= this.manifest.version + hash(packed)));
    this.vault = new VaultChop(this);
    this.registerView(SCAN, (leaf) => new ScanView(leaf, this));
    // Phones have no status bar.
    if (!Platform.isMobile) {
      this.statusBar = new StatusBar(this.addStatusBarItem(), this.current, () => this.openPanel());
      this.statusBar.show(this.settings.statusBar);
    }
    this.app.workspace.onLayoutReady(() => {
      // A failed start is tried again by the next chop, which reports what went wrong.
      this.engine.start().then(() => this.welcome(Boolean(saved)), () => {});
      this.marker.live.start();
      this.current.update();
      this.vault.load();
    });

    this.addRibbonIcon("scissors", "Open slop-chop panel", () => this.openPanel());
    this.addCommand({ id: "open-panel", name: "Open panel", callback: () => this.openPanel() });
    this.addCommand({
      id: "chop-note",
      name: "Chop note",
      checkCallback: (checking) => (checking ? Boolean(this.activeView()) : this.chopNote()),
    });
    this.addCommand({
      id: "review-note",
      name: "Review and chop note",
      checkCallback: (checking) => (checking ? Boolean(this.activeView()) : this.chopNote(this.activeView(), true)),
    });
    this.addCommand({
      id: "toggle-note",
      name: "Toggle checking for this note",
      checkCallback: (checking) => {
        const view = this.activeView();
        const off = view && this.scope.of(view.file).off;
        // The property cannot turn a note on in a folder that is excluded.
        if (!view || off === "folder") return false;
        if (!checking) this.setChecking(view.file, Boolean(off), true);
        return true;
      },
    });
    this.addCommand({
      id: "chop-selection",
      name: "Chop selection",
      editorCheckCallback: (checking, editor, owner) => {
        const ranges = selectedRanges(editor);
        if (ranges.length === 0) return false;
        if (!checking) this.chopper.chop(owner, ranges, this.settings.alwaysReview);
        return true;
      },
    });
    this.addCommand({
      id: "chop-last-paste",
      name: "Chop last paste",
      editorCheckCallback: (checking, editor, owner) => {
        const ranges = editor.cm && editor.cm.state ? lastPaste(editor.cm.state) : [];
        if (ranges.length === 0) return false;
        if (!checking) this.chopper.chop(owner, ranges, this.settings.alwaysReview);
        return true;
      },
    });
    this.addCommand({ id: "scan-vault", name: "Scan vault", callback: () => this.scanVault() });
    this.addCommand({
      id: "undo-vault-chop",
      name: "Undo last vault chop",
      checkCallback: (checking) => {
        if (!this.vault.last.has() || this.vault.isBusy()) return false;
        if (!checking) this.vault.showChanges();
        return true;
      },
    });
    for (const command of this.marker.commands()) this.addCommand(command);
    this.addSettingTab(new SlopChopSettingTab(this.app, this));

    for (const name of ["active-leaf-change", "file-open", "layout-change"]) {
      this.registerEvent(this.app.workspace.on(name, () => this.current.update()));
    }
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        this.current.modified(file);
        this.scan.touch(file);
        this.chopper.moved(file);
        this.vault.moved(file);
      }),
    );
    this.registerEvent(this.app.metadataCache.on("changed", () => this.rescope()));
    this.registerEvent(
      this.app.vault.on("rename", (file, from) => {
        this.ignores.rename(from, file.path);
        this.scan.rename(from, file.path);
        this.vault.last.rename(from, file.path);
        if (this.scope.rename(from, file.path)) this.saveData(this.settings);
        this.rescope();
      }),
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        this.ignores.forget(file.path);
        this.scan.forget(file.path);
        this.vault.last.remove(file.path).then(() => this.vault.notify());
      }),
    );
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor, owner) => {
        const ranges = selectedRanges(editor);
        if (ranges.length > 0) {
          menu.addItem((item) =>
            item.setTitle("Chop selection").setIcon("scissors").onClick(() => this.chopper.chop(owner, ranges, this.settings.alwaysReview)),
          );
        }
        this.marker.addToMenu(menu, editor);
      }),
    );
    this.registerEvent(
      this.app.workspace.on("editor-change", (editor, owner) => {
        if (this.chopper.watching(owner.file)) this.chopper.changed(owner.file, editor.getValue());
        this.chopper.moved(owner.file);
        if (owner.file) this.vault.moved(owner.file);
      }),
    );
  }

  // onunload stops the engine and its worker.
  onunload() {
    this.stage.close();
    this.vault.close();
    this.scan.close();
    this.current.close();
    this.marker.live.close();
    this.chopper.close();
    this.engine.close();
  }

  // welcome says once, ever, what the underlines are. With saved settings the plugin was here before,
  // when the scissors still chopped. Without a worker there are no underlines to speak of.
  async welcome(updated) {
    const { settings } = this;
    if (settings.welcomed || !settings.underline || this.engine.mode !== "worker") return;
    settings.welcomed = true;
    const scissors = updated ? " The scissors now open the panel. Chop note is in there, and still a command." : "";
    const turnOff = () => {
      settings.underline = false;
      return this.saveSettings();
    };
    const words = `slop-chop now underlines stock phrasing as you write. Hover to see why.${scissors}`;
    showNotice(words, { "Got it": () => {}, "Turn off": turnOff }, 0);
    await this.saveData(settings);
  }

  // activeView returns the note in use, or null. Someone in the panel is using the note beside it.
  activeView() {
    const { workspace } = this.app;
    return workspace.getActiveViewOfType(MarkdownView) || (workspace.getActiveViewOfType(PanelView) && noteInFront(this.app));
  }

  // moves reports whether a window shows motion. The system's own setting always wins.
  moves(win) {
    return this.settings.showChop && !(win.matchMedia && win.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  // openPanel shows the panel.
  openPanel() {
    return openPanel(this.app);
  }

  // scanVault shows the results of the vault and starts a scan.
  async scanVault() {
    await openScan(this.app);
    await this.startScan();
  }

  // startScan starts a scan, which clears the result of a vault chop. It waits for none that is running.
  async startScan() {
    if (this.vault.isBusy()) return;
    this.vault.finish();
    await this.scan.start();
  }

  // accept takes the findings of a note and returns them with ignored set on the ones that are. A
  // whole check also forgets what was ignored in a sentence that is gone.
  accept(file, text, findings, partial = false) {
    if (!file) return findings;
    if (!partial) this.ignores.prune(file.path, text);
    return this.ignores.mark(file.path, text, findings);
  }

  // ignore hides findings of a note where they stand. Ignoring is no edit, so the editor cannot take
  // back a whole group of them, and a notice can.
  ignore(file, text, findings) {
    const entries = this.ignores.add(file.path, text, findings);
    this.reflag(file);
    if (findings.length < 2) return;
    showNotice(`Ignored ${findings.length} places.`, {
      Undo: () => {
        this.ignores.drop(file.path, entries);
        this.reflag(file);
      },
    });
  }

  // unignore shows findings of a note again.
  unignore(file, text, findings) {
    this.ignores.remove(file.path, text, findings);
    this.reflag(file);
  }

  // carryIgnored keeps tells ignored through changes of ours to the words around them.
  carryIgnored(file, text, changes) {
    const kept = this.ignores.moved(file.path, text, changes);
    if (kept.length > 0) this.ignores.add(file.path, applyChanges(text, changes), kept);
  }

  // reflag shows at once which tells of a note are ignored now, and has its score worked out again.
  reflag(file) {
    const mark = (text, findings) => this.ignores.mark(file.path, text, findings);
    this.marker.live.reflag(file, mark);
    this.current.reflag(file, mark);
    this.scan.touch(file);
    this.recheck();
  }

  // recheck reads the open notes again.
  recheck() {
    this.marker.live.recheck();
    this.current.recheck();
  }

  // rescope hears that a note may be treated differently now.
  rescope() {
    this.marker.live.rescope();
    this.current.rescope();
  }

  // setChecking turns checking of a note on or off in its properties, and says so if asked.
  async setChecking(file, on, say = false) {
    try {
      // The app changes the saved note, so what was just typed has to be in it.
      await new Note(this.app, { file }).save();
      await this.scope.set(file, on);
      if (say) new Notice(`Checking is ${on ? "on" : "off"} for this note.`);
    } catch (err) {
      new Notice("Could not change the properties of this note: " + ((err && err.message) || err));
    }
  }

  // chopNote chops a note, the one in use unless told, and reports whether there is one.
  chopNote(view = this.activeView(), review = this.settings.alwaysReview) {
    if (view) this.chopper.chop(view, null, review);
    return Boolean(view);
  }

  // choices returns the presets and spellings the engine offers.
  choices() {
    return this.engine.call("slopChoices", {});
  }

  // engineSettings resolves with the settings for a file in the shape the engine takes. A note can ask
  // for a preset of its own.
  async engineSettings(file = null) {
    await this.scope.ready(file);
    return this.settingsFor(file);
  }

  // settingsFor returns the same at once, for when the preset names are known.
  settingsFor(file) {
    const { preset } = this.scope.of(file);
    return engineSettings(preset ? { ...this.settings, preset } : this.settings);
  }

  // saveSettings persists the settings and applies them to the open notes.
  async saveSettings() {
    this.marker.refresh();
    this.current.recheck();
    this.scan.notify();
    if (this.statusBar) this.statusBar.show(this.settings.statusBar);
    await this.saveData(this.settings);
  }
}

// selectedRanges returns the parts of a note that are selected, in offsets.
function selectedRanges(editor) {
  return editor
    .listSelections()
    .map(({ anchor, head }) => [editor.posToOffset(anchor), editor.posToOffset(head)].sort((a, b) => a - b))
    .filter(([from, to]) => from < to)
    .map(([from, to]) => ({ from, to }));
}

module.exports = SlopChopPlugin;
