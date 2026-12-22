/* slop-chop for Obsidian. Chops AI slop from a note or a selection with the same rules
   engine as slop-chop.com, shipped inside main.js as gzipped WebAssembly and run in the
   app. No filesystem access, no network: your text never leaves the vault. This file is
   the plugin's entry; `make obsidian` generates engine/, the Go runtime and the engine
   payload as modules, and bundles it all into obsidian/dist/main.js, the file releases
   ship. */
"use strict";

const { Plugin, PluginSettingTab, Setting, Notice, MarkdownView } = require("obsidian");
const { Engine } = require("./src/engine");
const runtime = require("./engine/runtime");
const packed = require("./engine/payload");

// DEFAULT_SETTINGS is the plugin's saved state before the user changes anything.
const DEFAULT_SETTINGS = {
  preset: "cleaver",
  voiceKeep: "",
  voicePrefer: "",
  voiceAvoid: "",
};

// parseLines splits a textarea into trimmed, non-empty lines.
function parseLines(text) {
  return (text || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

// parsePairs reads "from => to" lines into a map, an empty to meaning drop.
function parsePairs(text) {
  const out = {};
  for (const line of parseLines(text)) {
    const i = line.indexOf("=>");
    const from = (i < 0 ? line : line.slice(0, i)).trim();
    const to = i < 0 ? "" : line.slice(i + 2).trim();
    if (from) out[from] = to;
  }
  return out;
}

// replaceAll swaps the whole editor contents while keeping the scroll position and a
// clamped cursor, so a chop does not jump the view back to the top of the note.
function replaceAll(editor, output) {
  const cursor = editor.getCursor();
  const scroll = editor.getScrollInfo();
  editor.setValue(output);
  const line = Math.min(cursor.line, editor.lastLine());
  const ch = Math.min(cursor.ch, editor.getLine(line).length);
  editor.setCursor({ line, ch });
  editor.scrollTo(scroll.left, scroll.top);
}

// SlopChopPlugin wires the engine to Obsidian commands and a settings tab.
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
    this.app.workspace.onLayoutReady(() => {
      // A failed start is tried again by the next chop, which reports what went wrong.
      this.engine.start().catch(() => {});
    });

    this.addRibbonIcon("scissors", "Chop the slop", () => this.chopActiveFile());
    this.addCommand({ id: "chop-note", name: "Chop note", callback: () => this.chopActiveFile() });
    this.addCommand({
      id: "chop-selection",
      name: "Chop selection",
      editorCallback: (editor) => this.chopSelection(editor),
    });
    this.addSettingTab(new SlopChopSettingTab(this.app, this));
  }

  // onunload stops the engine and its worker.
  onunload() {
    this.engine.close();
  }

  // presets returns the active preset list.
  presets() {
    return this.settings.preset ? [this.settings.preset] : [];
  }

  // voice returns the saved voice as the engine's {keep, prefer, avoid}, which the engine
  // folds over the presets the way the CLI folds a voice file.
  voice() {
    return {
      keep: parseLines(this.settings.voiceKeep),
      prefer: parsePairs(this.settings.voicePrefer),
      avoid: parseLines(this.settings.voiceAvoid),
    };
  }

  // engineSettings returns the saved choices in the shape the engine takes.
  engineSettings() {
    return { presets: this.presets(), dialect: "", voice: this.voice() };
  }

  // chop runs the engine over text and returns the cleaned output with before and after
  // scores, or an error.
  async chop(text) {
    try {
      const res = await this.engine.check(text, this.engineSettings(), { fix: true });
      return { output: res.output, before: res.score.value, after: res.after.score.value };
    } catch (err) {
      return { error: (err && err.message) || String(err) };
    }
  }

  // chopActiveFile chops the whole active note in place.
  async chopActiveFile() {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) {
      new Notice("slop-chop: open a note first");
      return;
    }
    const editor = view.editor;
    const text = editor.getValue();
    if (!text.trim()) return;
    const res = await this.chop(text);
    if (res.error) {
      new Notice("slop-chop: " + res.error);
      return;
    }
    if (editor.getValue() !== text) {
      new Notice("slop-chop: the note changed while chopping; nothing applied");
      return;
    }
    replaceAll(editor, res.output);
    new Notice("Chopped · slop " + res.before + " → " + res.after);
  }

  // chopSelection chops the selection in place, or the whole note when nothing is selected.
  async chopSelection(editor) {
    const sel = editor.getSelection();
    if (!sel) {
      await this.chopActiveFile();
      return;
    }
    if (!sel.trim()) return;
    // Pin the exact range that was chopped. Guarding only on the whole-note text would let a
    // selection that moved during the async chop, to identical text elsewhere, take the swap
    // in the wrong place; replacing the pinned range instead of the live selection avoids it.
    const from = editor.getCursor("from");
    const to = editor.getCursor("to");
    const snapshot = editor.getValue();
    const res = await this.chop(sel);
    if (res.error) {
      new Notice("slop-chop: " + res.error);
      return;
    }
    if (editor.getValue() !== snapshot) {
      new Notice("slop-chop: the note changed while chopping; nothing applied");
      return;
    }
    editor.replaceRange(res.output, from, to);
    new Notice("Chopped · slop " + res.before + " → " + res.after);
  }

  // saveSettings persists the settings.
  async saveSettings() {
    await this.saveData(this.settings);
  }
}

// SlopChopSettingTab is the settings pane for the preset and the voice.
class SlopChopSettingTab extends PluginSettingTab {
  // constructor keeps a handle to the plugin so controls can save.
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  // display builds the settings controls.
  display() {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Preset")
      .setDesc("Which built-in preset to apply. cleaver is the aggressive one.")
      .addText((t) =>
        t.setValue(this.plugin.settings.preset).onChange(async (v) => {
          this.plugin.settings.preset = v.trim();
          await this.plugin.saveSettings();
        }),
      );

    const voiceField = (name, desc, key) =>
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addTextArea((t) =>
          t.setValue(this.plugin.settings[key]).onChange(async (v) => {
            this.plugin.settings[key] = v;
            await this.plugin.saveSettings();
          }),
        );

    voiceField("Keep", "One per line. Words and phrases to never flag or cut.", "voiceKeep");
    voiceField("Prefer", "One per line, from => to. Your swap wins. An empty to drops the word.", "voicePrefer");
    voiceField("Avoid", "One per line. Your own words to flag wherever they appear.", "voiceAvoid");
  }
}

module.exports = SlopChopPlugin;
