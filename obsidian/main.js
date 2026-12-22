/* slop-chop for Obsidian. Chops AI slop from a note or a selection with the same rules
   engine as slop-chop.com, shipped inside main.js as gzipped WebAssembly and run in the
   app. No filesystem access, no network: your text never leaves the vault. This file is
   the plugin's entry; `make obsidian` generates engine/, the Go runtime and the engine
   payload as modules, and bundles it all into obsidian/dist/main.js, the file releases
   ship. */
"use strict";

const { Plugin, Notice, MarkdownView } = require("obsidian");
const { Chopper } = require("./src/chopper");
const { Engine } = require("./src/engine");
const { DEFAULT_SETTINGS, engineSettings } = require("./src/settings");
const { SlopChopSettingTab } = require("./src/settings-tab");
const runtime = require("./engine/runtime");
const packed = require("./engine/payload");

// SlopChopPlugin wires the engine to Obsidian.
class SlopChopPlugin extends Plugin {
  // onload registers the ribbon, commands, and settings. The engine starts once the workspace
  // is up, so it never slows the app's own startup.
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.engine = new Engine({
      runtime,
      packed,
      onFallback: () =>
        new Notice("slop-chop could not start in the background, so chopping a long note may pause the app."),
    });
    this.chopper = new Chopper(this.app, this.engine, () => engineSettings(this.settings));
    this.app.workspace.onLayoutReady(() => {
      // A failed start is tried again by the next chop, which reports what went wrong.
      this.engine.start().catch(() => {});
    });

    this.addRibbonIcon("scissors", "Chop note", () => {
      if (!this.chopNote()) new Notice("Open a note to chop it.");
    });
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
    this.addSettingTab(new SlopChopSettingTab(this.app, this));

    this.registerEvent(
      this.app.workspace.on("editor-change", (editor, owner) => {
        if (this.chopper.watching(owner.file)) this.chopper.changed(owner.file, editor.getValue());
      }),
    );
  }

  // onunload stops the engine and its worker.
  onunload() {
    this.engine.close();
  }

  // activeView returns the note in front, or null.
  activeView() {
    return this.app.workspace.getActiveViewOfType(MarkdownView);
  }

  // chopNote chops the note in front and reports whether there is one.
  chopNote() {
    const view = this.activeView();
    if (view) this.chopper.chop(view);
    return Boolean(view);
  }

  // choices returns the presets and spellings the engine offers.
  choices() {
    return this.engine.call("slopChoices", {});
  }

  // saveSettings persists the settings.
  async saveSettings() {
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
