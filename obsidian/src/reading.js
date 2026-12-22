/* A note in reading view, which has no editor to keep its tells. It is read from its file, and read
   again when the file changes. */
"use strict";

const { Notice } = require("obsidian");
const { Text } = require("@codemirror/state");
const { linkedNote } = require("./links");
const { fixOf, newTell } = require("./marks");
const { Note } = require("./note");

// Reading holds the tells of one note in reading view. onChange is called when there is something
// new to show.
class Reading {
  constructor(plugin, view, onChange) {
    Object.assign(this, { plugin, view, onChange, file: view.file });
    this.note = new Note(plugin.app, view);
    this.version = 0;
    this.text = "";
    this.tells = [];
    this.result = null;
    this.error = null;
    this.running = 0;
    this.fixing = false;
  }

  // load reads the note and checks it. The last answer stays until the new one is in.
  async load() {
    const { app, engine, scope } = this.plugin;
    const version = ++this.version;
    engine.changed(this, version);
    this.error = null;
    this.sign = scope.sign(this.file);
    if (scope.of(this.file).off) {
      this.tells = [];
      this.result = null;
      this.onChange();
      return;
    }
    this.running++;
    this.onChange();
    try {
      await engine.start();
      if (engine.mode !== "worker") return;
      const settings = await this.plugin.engineSettings(this.file);
      const text = await app.vault.cachedRead(this.file);
      const answer = await engine.check(text, settings, { key: this, version });
      if (!answer) return;
      this.text = text;
      this.tells = this.plugin.accept(this.file, text, answer.findings).map((finding) => this.placed(finding));
      this.result = { score: answer.score, band: answer.band };
    } catch (err) {
      if (version === this.version) this.error = err;
    } finally {
      this.running--;
      this.onChange();
    }
  }

  // placed returns the tell of a finding, as the one it was in the last answer if it still stands.
  placed(finding) {
    const tell = newTell(finding);
    const old = this.tells.find((t) => t.from === tell.from && t.finding.rule === finding.rule && t.text === tell.text);
    return old ? { ...tell, id: old.id } : tell;
  }

  // linked says why a tell in a heading is not ours to fix, or nothing.
  linked({ from }) {
    // The two characters of a Windows line break must stay two for the places to hold.
    const doc = Text.of(this.text.replace(/\r\n/g, " \n").split("\n"));
    return linkedNote(this.plugin.app, this.file, doc, from);
  }

  // fix fixes one tell in the file.
  async fix(tell) {
    if (this.fixing) return;
    const linked = tell.finding.heading ? this.linked(tell) : "";
    if (linked) {
      new Notice(linked);
      return;
    }
    this.fixing = true;
    try {
      const change = fixOf(tell, (from, to) => this.text.slice(from, to));
      if (!change || !(await this.note.apply(this.text, [change]))) {
        new Notice("The note has changed here, so nothing was fixed.");
      }
      await this.load();
    } finally {
      this.fixing = false;
    }
  }

  // ignore hides one tell where it stands.
  ignore(tell) {
    this.plugin.ignores.add(this.file.path, this.text, tell.finding);
    this.tells = this.tells.filter((t) => t !== tell);
    this.onChange();
    this.plugin.recheck();
  }

  // jump scrolls the note to a tell. Reading view goes by line.
  jump({ from }) {
    this.view.setEphemeralState({ line: this.text.slice(0, from).split("\n").length - 1 });
  }

  // close drops any check still running.
  close() {
    this.version = Infinity;
    this.onChange = () => {};
    this.plugin.engine.forget(this);
  }
}

module.exports = { Reading };
