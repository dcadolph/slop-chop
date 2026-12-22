/* slop-chop for Obsidian. Chops AI slop from a note or a selection with the same rules
   engine as slop-chop.com, shipped inside main.js as gzipped WebAssembly and run in the
   app. No filesystem access, no network: your text never leaves the vault. This file is
   the plugin's entry; `make obsidian` generates engine/, the Go runtime and the engine
   payload as modules, and bundles it all into obsidian/dist/main.js, the file releases
   ship. */
"use strict";

const { Plugin, Notice, MarkdownView, Platform } = require("obsidian");
const { Chopper } = require("./src/chopper");
const { Current } = require("./src/current");
const { Engine } = require("./src/engine");
const { Ignores } = require("./src/ignores");
const { Marker } = require("./src/marker");
const { noteInFront } = require("./src/note");
const { PANEL, PanelView, openPanel } = require("./src/panel");
const { DEFAULT_SETTINGS, engineSettings } = require("./src/settings");
const { SlopChopSettingTab } = require("./src/settings-tab");
const { StatusBar } = require("./src/status-bar");
const runtime = require("./engine/runtime");
const packed = require("./engine/payload");

// SlopChopPlugin wires the engine to Obsidian.
class SlopChopPlugin extends Plugin {
  // onload registers the panel, commands, and settings. The engine starts once the workspace
  // is up, so it never slows the app's own startup.
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, { ignored: {} }, await this.loadData());
    this.engine = new Engine({
      runtime,
      packed,
      onFallback: () =>
        new Notice("slop-chop could not start in the background, so underlines are off and chopping a long note may pause the app."),
    });
    this.ignores = new Ignores(this.settings.ignored, () => this.saveData(this.settings));
    this.chopper = new Chopper(this.app, this.engine, () => this.engineSettings(), this.ignores, () => this.openPanel());
    this.marker = new Marker(this);
    this.registerEditorExtension(this.marker.extension);
    this.current = new Current(this);
    this.registerView(PANEL, (leaf) => new PanelView(leaf, this));
    // Phones have no status bar.
    if (!Platform.isMobile) {
      this.statusBar = new StatusBar(this.addStatusBarItem(), this.current, () => this.openPanel());
      this.statusBar.show(this.settings.statusBar);
    }
    this.app.workspace.onLayoutReady(() => {
      // A failed start is tried again by the next chop, which reports what went wrong.
      this.engine.start().catch(() => {});
      this.marker.live.start();
      this.current.update();
    });

    this.addRibbonIcon("scissors", "Open slop-chop panel", () => this.openPanel());
    this.addCommand({ id: "open-panel", name: "Open panel", callback: () => this.openPanel() });
    this.addCommand({
      id: "chop-note",
      name: "Chop note",
      checkCallback: (checking) => (checking ? Boolean(this.activeView()) : this.chopNote()),
    });
    this.addCommand({
      id: "chop-selection",
      name: "Chop selection",
      editorCheckCallback: (checking, editor, owner) => {
        const ranges = selectedRanges(editor);
        if (ranges.length === 0) return false;
        if (!checking) this.chopper.chop(owner, ranges);
        return true;
      },
    });
    for (const command of this.marker.commands()) this.addCommand(command);
    this.addSettingTab(new SlopChopSettingTab(this.app, this));

    for (const name of ["active-leaf-change", "file-open", "layout-change"]) {
      this.registerEvent(this.app.workspace.on(name, () => this.current.update()));
    }
    this.registerEvent(this.app.vault.on("modify", (file) => this.current.modified(file)));
    this.registerEvent(this.app.vault.on("rename", (file, from) => this.ignores.rename(from, file.path)));
    this.registerEvent(this.app.vault.on("delete", (file) => this.ignores.forget(file.path)));
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor, owner) => {
        const ranges = selectedRanges(editor);
        if (ranges.length > 0) {
          menu.addItem((item) =>
            item.setTitle("Chop selection").setIcon("scissors").onClick(() => this.chopper.chop(owner, ranges)),
          );
        }
        this.marker.addToMenu(menu, editor);
      }),
    );
    this.registerEvent(
      this.app.workspace.on("editor-change", (editor, owner) => {
        if (this.chopper.watching(owner.file)) this.chopper.changed(owner.file, editor.getValue());
      }),
    );
  }

  // onunload stops the engine and its worker.
  onunload() {
    this.current.close();
    this.marker.live.close();
    this.chopper.close();
    this.engine.close();
  }

  // activeView returns the note in use, or null. Someone in the panel is using the note beside it.
  activeView() {
    const { workspace } = this.app;
    return workspace.getActiveViewOfType(MarkdownView) || (workspace.getActiveViewOfType(PanelView) && noteInFront(this.app));
  }

  // openPanel shows the panel.
  openPanel() {
    return openPanel(this.app);
  }

  // accept takes the findings of a note and returns the ones to show, without the ignored ones. A
  // whole check also forgets what was ignored in a sentence that is gone.
  accept(file, text, findings, partial = false) {
    if (!file) return findings;
    if (!partial) this.ignores.prune(file.path, text);
    return this.ignores.split(file.path, text, findings).shown;
  }

  // recheck reads the open notes again.
  recheck() {
    this.marker.live.recheck();
    this.current.recheck();
  }

  // chopNote chops a note, the one in use unless told, and reports whether there is one.
  chopNote(view = this.activeView()) {
    if (view) this.chopper.chop(view);
    return Boolean(view);
  }

  // choices returns the presets and spellings the engine offers.
  choices() {
    return this.engine.call("slopChoices", {});
  }

  // engineSettings returns the settings in the shape the engine takes.
  engineSettings() {
    return engineSettings(this.settings);
  }

  // saveSettings persists the settings and applies them to the open notes.
  async saveSettings() {
    this.marker.refresh();
    this.current.recheck();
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
