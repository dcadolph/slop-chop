/* Marks for the plugin: the one editor extension, what the popover's buttons do, and the commands on
   a tell. */
"use strict";

const { Notice, editorInfoField } = require("obsidian");
const { linkedNote } = require("./links");
const { Live } = require("./live");
const marks = require("./marks");
const { Note } = require("./note");
const { showNotice } = require("./notice");
const { pasteOffer } = require("./paste");
const { parseWords } = require("./settings");
const { heatStrip } = require("./strip");
const { keepable, missedFixes } = require("./tell");

// fileOf returns the file an editor state shows, or null.
function fileOf(state) {
  const info = state.field(editorInfoField, false);
  return (info && info.file) || null;
}

// ownerOf returns what the app says an editor belongs to: something with an editor and a file.
function ownerOf(view) {
  return view.state.field(editorInfoField);
}

// Marker owns live checking and the marks.
class Marker {
  // constructor takes the plugin, whose settings, engine, and ignores it uses.
  constructor(plugin) {
    this.plugin = plugin;
    this.live = new Live({
      engine: plugin.engine,
      settings: (file) => plugin.engineSettings(file),
      scope: plugin.scope,
      fileOf,
      ignored: (file, text) => (file ? plugin.ignores.locate(file.path, text) : []),
      accept: (file, text, findings, partial) => plugin.accept(file, text, findings, partial),
    });
    this.live.enabled = plugin.settings.underline;
    this.actions = {
      fix: (view, tells) => this.fix(view, tells),
      ignore: (view, tells) => this.ignore(view, tells),
      unignore: (view, tells) => this.unignore(view, tells),
      keep: (_view, tell) => this.keep(tell),
      canIgnore: (view) => Boolean(fileOf(view.state)),
      linked: (view, tell) => this.linked(view, tell),
    };
    this.strip = heatStrip((view) => plugin.stage.movesIn(view));
    this.paste = pasteOffer({
      look: (view, ranges) => this.lookAtPaste(view, ranges),
      chop: (view, ranges) => plugin.chopper.chop(ownerOf(view), ranges, plugin.settings.alwaysReview),
    });
    // The app holds on to this array, so its contents change and the array stays.
    this.extension = [];
    this.fill();
  }

  // fill sets the editor extension for the settings in force.
  fill() {
    const draw = this.plugin.settings.underline ? [marks.drawing(this.actions), this.strip] : [];
    this.extension.splice(0, this.extension.length, marks.tracking(this.live), this.plugin.stage.extension, this.paste, ...draw);
  }

  // sampleExtension returns marks for a text that is no note, shown whatever the settings say.
  sampleExtension() {
    return [marks.tracking(this.live, true), this.plugin.stage.extension, marks.drawing(this.actions)];
  }

  // lookAtPaste counts the tells in what was pasted, or resolves with null where no offer is wanted.
  // Without a worker the count would hold up the app.
  async lookAtPaste(view, ranges) {
    const { chopper, engine, scope, settings } = this.plugin;
    const file = fileOf(view.state);
    if (!settings.offerPaste || !file || engine.mode !== "worker" || scope.of(file).off) return null;
    return chopper.count(new Note(this.plugin.app, ownerOf(view)), view.state.doc.toString(), ranges);
  }

  // refresh applies the underline setting to every open editor.
  refresh() {
    this.live.enabled = this.plugin.settings.underline;
    this.fill();
    this.plugin.app.workspace.updateOptions();
    this.live.recheck();
  }

  // fix fixes tells in one step, unless one is in a heading that has links to it.
  fix(view, tells) {
    const linked = tells.map((t) => (t.finding.heading ? this.linked(view, t) : "")).find(Boolean);
    if (linked) {
      new Notice(linked);
      return;
    }
    const file = fileOf(view.state);
    const text = view.state.doc.toString();
    const changes = marks.fixTells(view, tells, this.plugin.stage);
    if (file) {
      this.plugin.carryIgnored(file, text, changes);
      this.plugin.current.ease(file);
    }
    const missed = missedFixes(changes.length, tells.length);
    if (missed) new Notice(missed);
  }

  // ignore hides tells where they stand.
  ignore(view, tells) {
    const file = fileOf(view.state);
    if (file) this.plugin.ignore(file, view.state.doc.toString(), tells.map(marks.standing));
  }

  // unignore shows tells again that were ignored.
  unignore(view, tells) {
    const file = fileOf(view.state);
    if (file) this.plugin.unignore(file, view.state.doc.toString(), tells.map(marks.standing));
  }

  // keep adds a tell's word to the voice, and offers to take it out again.
  async keep(tell) {
    const word = keepable(tell.finding);
    const { settings } = this.plugin;
    const words = () => parseWords(settings.voiceKeep).value;
    const save = async (lines) => {
      settings.voiceKeep = lines.join("\n");
      await this.plugin.saveSettings();
    };
    if (!words().includes(word)) await save([...words(), word]);
    showNotice(`Keeping “${word}” everywhere.`, { Undo: () => save(words().filter((w) => w !== word)) });
  }

  // linked says why a tell in a heading is not ours to fix, or nothing when no link needs it.
  linked(view, { from }) {
    const file = fileOf(view.state);
    return file ? linkedNote(this.plugin.app, file, view.state.doc, from) : "";
  }

  // commands returns the commands on tells.
  commands() {
    const atCursor = (id, name, run, allowed = () => true) => ({
      id,
      name,
      editorCheckCallback: (checking, editor) => {
        const tell = this.tellAt(editor);
        if (!tell || !allowed(tell, editor.cm)) return false;
        if (!checking) run(editor.cm, tell);
        return true;
      },
    });
    const step = (id, name, by) => ({
      id,
      name,
      editorCheckCallback: (checking, editor) => {
        const tells = editor.cm && editor.cm.state.field(marks.tellsField, false);
        if (!tells || !tells.some((t) => t.marked)) return false;
        if (!checking) marks.nextTell(editor.cm, by);
        return true;
      },
    });
    return [
      atCursor("explain-tell", "Explain tell at cursor", marks.openTell, (_tell, view) => marks.canOpen(view)),
      atCursor("fix-tell", "Fix tell at cursor", (view, tell) => this.fix(view, [tell]), (t) => t.finding.replacement !== undefined),
      atCursor("ignore-tell", "Ignore tell at cursor", (view, tell) => this.ignore(view, [tell])),
      step("next-tell", "Next tell", 1),
      step("previous-tell", "Previous tell", -1),
      {
        id: "toggle-underlines",
        name: "Toggle underlines",
        callback: async () => {
          this.plugin.settings.underline = !this.plugin.settings.underline;
          await this.plugin.saveSettings();
        },
      },
    ];
  }

  // tellAt returns the tell at an editor's cursor, or null.
  tellAt(editor) {
    return editor.cm && editor.cm.state ? marks.tellAtCursor(editor.cm.state) : null;
  }

  // addToMenu adds the tell under a right click to the editor's menu.
  addToMenu(menu, editor) {
    const tell = this.tellAt(editor);
    if (!tell) return;
    const add = (title, icon, run) =>
      menu.addItem((item) => item.setTitle(title).setIcon(icon).onClick(() => run(editor.cm, [tell])));
    if (tell.finding.replacement !== undefined) add("Fix", "scissors", this.actions.fix);
    add("Ignore", "eye-off", this.actions.ignore);
  }
}

module.exports = { Marker };
