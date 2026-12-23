/* A note in reading view, which has no editor to keep its tells. It is read from its file, and read
   again when the file changes. */
"use strict";

const { Notice } = require("obsidian");
const { Text } = require("@codemirror/state");
const { linkedNote } = require("./links");
const { fixesOf, newTell } = require("./marks");
const { Note } = require("./note");
const { missedFixes } = require("./tell");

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
      const answer = await engine.check(text, settings, { key: this, version, ignored: this.plugin.ignores.locate(this.file.path, text) });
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

  // fix fixes tells in the file, in one step.
  async fix(tells) {
    if (this.fixing) return;
    const linked = tells.map((t) => (t.finding.heading ? this.linked(t) : "")).find(Boolean);
    if (linked) {
      new Notice(linked);
      return;
    }
    this.fixing = true;
    try {
      const { text } = this;
      const changes = fixesOf(tells, (from, to) => text.slice(from, to));
      const applied = changes.length > 0 && (await this.note.apply(text, changes));
      if (applied) {
        this.plugin.carryIgnored(this.file, text, changes);
        this.plugin.current.ease(this.file);
      }
      const missed = missedFixes(applied ? changes.length : 0, tells.length);
      if (missed) new Notice(missed);
      await this.load();
    } finally {
      this.fixing = false;
    }
  }

  // reflag sets which tells are ignored, after that changed.
  reflag(mark) {
    const findings = mark(this.text, this.tells.map((t) => t.finding));
    this.tells = this.tells.map((t, i) => ({ ...t, finding: findings[i] }));
    this.onChange();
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
