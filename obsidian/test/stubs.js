/* Stand-ins that let the plugin run under plain node: the obsidian module, and a Web Worker
   built on a node thread. */
"use strict";

const Module = require("node:module");
const { resolveObjectURL } = require("node:buffer");
const threads = require("node:worker_threads");

// notices collects the text of every notice shown, and shown the notices themselves.
const notices = [];
const shown = [];

// Element is a page element with what the plugin uses of one, Obsidian's helpers included.
class Element {
  constructor(tag = "div") {
    Object.assign(this, { tag, children: [], className: "", attrs: {}, listeners: {}, disabled: false, value: "" });
    this.own = "";
  }
  get textContent() {
    return this.own + this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
  }
  set textContent(text) {
    this.children = [];
    this.own = text;
  }
  setText(text) {
    this.textContent = text;
  }
  append(...items) {
    for (const item of items) {
      this.children.push(item);
      if (item instanceof Element) item.parent = this;
    }
  }
  remove() {
    this.parent.children = this.parent.children.filter((c) => c !== this);
  }
  empty() {
    this.textContent = "";
  }
  addClass(name) {
    this.className += " " + name;
  }
  setAttribute(name, value) {
    this.attrs[name] = value;
  }
  addEventListener(name, fn) {
    this.listeners[name] = fn;
  }
  click() {
    return this.listeners.click();
  }
  createEl(tag, { text = "", cls = "", attr = {} } = {}) {
    const el = new Element(tag);
    Object.assign(el, { own: text, className: cls, attrs: attr });
    this.append(el);
    return el;
  }
  createDiv(options) {
    return this.createEl("div", options);
  }
  createSpan(options) {
    return this.createEl("span", options);
  }
  // all returns every element below this one with the tag.
  all(tag) {
    const below = this.children.filter((c) => c instanceof Element);
    return below.flatMap((c) => [...(c.tag === tag ? [c] : []), ...c.all(tag)]);
  }
}

globalThis.document = {
  createElement: (tag) => new Element(tag),
  createDocumentFragment: () => new Element("fragment"),
};

// Control stands in for the dropdown and the text area of a setting.
class Control {
  constructor() {
    this.options = {};
    this.selectEl = { empty: () => (this.options = {}) };
    this.inputEl = new Element("textarea");
  }
  addOption(value, label) {
    this.options[value] = label;
    return this;
  }
  setPlaceholder() {
    return this;
  }
  setValue(value) {
    this.value = value;
    return this;
  }
  onChange(fn) {
    this.pick = fn;
    return this;
  }
}

// Setting is one row of a settings page. It adds itself to its container's rows.
class Setting {
  constructor(containerEl) {
    (containerEl.rows ||= []).push(this);
  }
  setName(name) {
    this.name = name;
    return this;
  }
  setDesc(desc) {
    this.desc = desc;
    return this;
  }
  setClass() {
    return this;
  }
  setHeading() {
    return this;
  }
  addDropdown(fn) {
    fn((this.control = new Control()));
    return this;
  }
  addTextArea(fn) {
    fn((this.control = new Control()));
    return this;
  }
}

// MarkdownView shows a note in an Editor, or in reading view when mode is "preview".
class MarkdownView {
  constructor(file, editor, mode = "source") {
    Object.assign(this, { file, editor, mode, saves: 0 });
  }
  getMode() {
    return this.mode;
  }
  async save() {
    this.saves++;
  }
}

// Editor is a text with the parts of Obsidian's editor the plugin uses. undo takes back the last
// dispatch, which is what one undo step is.
class Editor {
  constructor(text, selections = []) {
    Object.assign(this, { text, selections, dispatched: [], onChange: () => {} });
    this.cm = {
      dom: { isConnected: true },
      dispatch: (spec) => {
        this.dispatched.push({ ...spec, was: this.text });
        let out = "";
        let last = 0;
        for (const c of spec.changes) {
          if (c.from < last || c.to < c.from || c.to > this.text.length) throw new RangeError("bad change");
          out += this.text.slice(last, c.from) + c.insert;
          last = c.to;
        }
        this.type(out + this.text.slice(last));
      },
    };
  }
  getValue() {
    return this.text;
  }
  type(text) {
    this.text = text;
    this.onChange();
  }
  undo() {
    this.type(this.dispatched.pop().was);
  }
  listSelections() {
    return this.selections.map(([anchor, head]) => ({ anchor, head }));
  }
  posToOffset(pos) {
    return pos;
  }
}

// newApp returns an app with no notes. show puts one in front, and files holds closed ones.
function newApp() {
  const handlers = {};
  const app = {
    files: {},
    views: [],
    show(view) {
      app.views.push(view);
      app.front = view;
      if (view.editor) view.editor.onChange = () => handlers["editor-change"]?.(view.editor, view);
      return view;
    },
    workspace: {
      onLayoutReady: (fn) => fn(),
      getActiveViewOfType: () => app.front || null,
      getLeavesOfType: () => app.views.map((view) => ({ view })),
      on: (name, fn) => (handlers[name] = fn),
    },
    vault: {
      read: async (file) => app.files[file.path],
      process: async (file, fn) => (app.files[file.path] = fn(app.files[file.path])),
    },
  };
  return app;
}

// obsidian is the part of the obsidian module the plugin uses.
const obsidian = {
  Plugin: class {
    constructor(saved = null) {
      Object.assign(this, { commands: [], app: newApp(), saved });
    }
    async loadData() {
      return this.saved;
    }
    async saveData(data) {
      this.saved = JSON.parse(JSON.stringify(data));
    }
    addRibbonIcon(icon, title, fn) {
      this.ribbon = fn;
    }
    addSettingTab(tab) {
      this.tab = tab;
    }
    addCommand(command) {
      this.commands.push(command);
    }
    registerEvent() {}
  },
  PluginSettingTab: class {
    constructor(app) {
      this.app = app;
      this.containerEl = new Element();
    }
  },
  Modal: class {
    constructor(app) {
      this.app = app;
      this.contentEl = new Element();
    }
    setTitle() {}
    open() {
      obsidian.opened = this;
      this.onOpen();
    }
  },
  Setting,
  Notice: class {
    constructor(body) {
      this.body = body;
      this.buttons = body instanceof Element ? body.all("button") : [];
      this.message = body instanceof Element ? body.children[0] : body;
      notices.push(this.message);
      shown.push(this);
    }
    hide() {}
  },
  MarkdownView,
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

module.exports = { obsidian, notices, shown, Editor, MarkdownView, ThreadWorker };
