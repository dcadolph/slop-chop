/* Stand-ins that let the plugin run under plain node: the obsidian module, and a Web Worker
   built on a node thread. */
"use strict";

const Module = require("node:module");
const { resolveObjectURL } = require("node:buffer");
const threads = require("node:worker_threads");

// notices collects the text of every notice shown.
const notices = [];

// obsidian is the part of the obsidian module the plugin uses.
const obsidian = {
  Plugin: class {
    constructor() {
      this.commands = [];
      this.app = { workspace: { onLayoutReady: (fn) => fn(), getActiveViewOfType: () => null } };
    }
    async loadData() {
      return this.saved || null;
    }
    async saveData(data) {
      this.saved = data;
    }
    addRibbonIcon() {}
    addSettingTab() {}
    addCommand(command) {
      this.commands.push(command);
    }
  },
  PluginSettingTab: class {},
  Setting: class {},
  Notice: class {
    constructor(text) {
      notices.push(text);
    }
  },
  MarkdownView: class {},
};

const load = Module._load;
Module._load = (name, ...rest) => (name === "obsidian" ? obsidian : load(name, ...rest));

// PRELUDE gives a node thread the message functions a Web Worker has.
const PRELUDE = `
const { parentPort } = require("node:worker_threads");
globalThis.postMessage = (data) => parentPort.postMessage(data);
parentPort.on("message", (data) => globalThis.onmessage({ data }));
`;

// ThreadWorker is a Web Worker over a node thread, for scripts made from a Blob.
class ThreadWorker {
  constructor(url) {
    this.stopped = false;
    this.queue = [];
    const blob = resolveObjectURL(url);
    blob.text().then((source) => {
      if (this.stopped) return;
      this.thread = new threads.Worker(PRELUDE + source, { eval: true });
      this.thread.on("message", (data) => this.onmessage({ data }));
      this.thread.on("error", (err) => this.onerror({ message: err.message }));
      for (const data of this.queue) this.thread.postMessage(data);
    });
  }
  postMessage(data) {
    if (this.thread) this.thread.postMessage(data);
    else this.queue.push(data);
  }
  terminate() {
    this.stopped = true;
    if (this.thread) this.thread.terminate();
  }
}

module.exports = { obsidian, notices, ThreadWorker };
