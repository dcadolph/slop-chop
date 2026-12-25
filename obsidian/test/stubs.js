/* Stand-ins that let the plugin run under plain node: the obsidian module, and a Web Worker
   built on a node thread. */
"use strict";

const assert = require("node:assert");
const Module = require("node:module");
const { StateField } = require("@codemirror/state");
const { JSDOM } = require("jsdom");
const { resolveObjectURL } = require("node:buffer");
const threads = require("node:worker_threads");

// notices collects the text of every notice shown, and shown the notices themselves.
const notices = [];
const shown = [];

// The page is jsdom's, with the helpers Obsidian adds to every element.
const { window } = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true });
for (const name of ["Window", "document", "MutationObserver", "HTMLElement", "Node"]) globalThis[name] = window[name];
globalThis.window = window;
globalThis.self = globalThis;
globalThis.createFragment = () => document.createDocumentFragment();
globalThis.requestAnimationFrame = window.requestAnimationFrame;
globalThis.cancelAnimationFrame = window.cancelAnimationFrame;
globalThis.getComputedStyle = window.getComputedStyle;
// jsdom lays nothing out, so every place measures as nothing.
window.Range.prototype.getClientRects = () => [];
window.Range.prototype.getBoundingClientRect = () => new window.DOMRect();

// WAIT_MS is how long a test waits for something before it fails. It only has to outlast a busy machine.
const WAIT_MS = 60000;

// until waits for fn to return something, and returns it.
async function until(fn, what) {
  const start = Date.now();
  for (;;) {
    const got = fn();
    if (got) return got;
    if (Date.now() - start > WAIT_MS) assert.fail(`gave up waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const listen = window.EventTarget.prototype.addEventListener;
const clicks = new WeakMap();
Object.assign(window.Node.prototype, {
  setText(text) {
    this.textContent = text;
  },
  empty() {
    this.replaceChildren();
    if (Array.isArray(this.rows)) this.rows = [];
  },
  addClass(name) {
    this.classList.add(name);
  },
  createEl(tag, { text = "", cls = "", attr = {} } = {}) {
    const el = document.createElement(tag);
    el.textContent = text;
    el.className = cls;
    for (const [name, value] of Object.entries(attr)) el.setAttribute(name, value);
    this.append(el);
    return el;
  },
  toggle(on) {
    this.style.display = on ? "" : "none";
  },
  createDiv(options) {
    return this.createEl("div", options);
  },
  createSpan(options) {
    return this.createEl("span", options);
  },
  // all returns every element below this one with the tag.
  all(tag) {
    return [...this.querySelectorAll(tag)];
  },
  addEventListener(name, fn, options) {
    if (name === "click") clicks.set(this, fn);
    listen.call(this, name, fn, options);
  },
});
// A click resolves once its listener has finished.
window.HTMLElement.prototype.click = async function () {
  await clicks.get(this)?.({});
};

// Control stands in for the dropdown and the text area of a setting.
class Control {
  constructor() {
    this.options = {};
    this.selectEl = { empty: () => (this.options = {}) };
    this.inputEl = document.createElement("textarea");
    this.buttonEl = document.createElement("button");
  }
  getValue() {
    return this.value;
  }
  setIcon() {
    return this;
  }
  setTooltip(text) {
    this.tooltip = text;
    return this;
  }
  setButtonText() {
    return this;
  }
  setDisabled(off) {
    this.disabled = off;
    return this;
  }
  onClick(fn) {
    this.press = fn;
    return this;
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
    this.settingEl = containerEl.createDiv();
  }
  setName(name) {
    this.name = name;
    return this;
  }
  setDesc(desc) {
    this.desc = desc;
    return this;
  }
  setClass(name) {
    this.settingEl.classList.add(name);
    return this;
  }
  setHeading() {
    return this;
  }
  addDropdown(fn) {
    fn((this.control = new Control()));
    return this;
  }
  addToggle(fn) {
    fn((this.control = new Control()));
    return this;
  }
  addText(fn) {
    return this.addToggle(fn);
  }
  addButton(fn) {
    return this.addToggle(fn);
  }
  addExtraButton(fn) {
    return this.addToggle(fn);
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
  setEphemeralState(state) {
    this.scrolled = state;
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
    side: [],
    tabs: [],
    times: {},
    stored: {},
    makers: {},
    show(view) {
      app.views.push(view);
      app.front = view;
      if (view.editor) view.editor.onChange = () => handlers["editor-change"]?.(view.editor, view);
      return view;
    },
    workspace: {
      onLayoutReady: (fn) => fn(),
      getActiveViewOfType: (type) => (app.front instanceof type ? app.front : null),
      getMostRecentLeaf: () => (app.front ? { view: app.front } : null),
      getLeavesOfType: (type) => (type === "markdown" ? [...app.views.map((view) => ({ view, getViewState: () => ({}) })), ...app.tabs.filter((l) => l.state.type === type)] : app.side.filter((l) => l.type === type)),
      // The sidebar opens a view the way the app does: it makes one, then has it draw itself.
      getRightLeaf: () => ({
        async setViewState({ type }) {
          this.type = type;
          this.view = app.makers[type](this);
          app.side.push(this);
          await this.view.onOpen();
        },
      }),
      // A tab in the main area. It holds a note opened in it, or a view of the plugin.
      getLeaf(kind) {
        const leaf = {
          kind,
          state: {},
          getViewState: () => leaf.state,
          async openFile(file) {
            leaf.state = { type: "markdown", state: { file: file.path } };
            if (!app.tabs.includes(leaf)) app.tabs.push(leaf);
          },
          async setViewState({ type }) {
            leaf.type = type;
            leaf.view = app.makers[type](leaf);
            leaf.view.app = app;
            app.side.push(leaf);
            await leaf.view.onOpen();
          },
        };
        return leaf;
      },
      setActiveLeaf: (leaf) => (app.active = leaf),
      revealLeaf: async (leaf) => (app.revealed = leaf),
      on: (name, fn) => (handlers[name] = fn),
      updateOptions: () => {},
    },
    trigger: (name, ...args) => handlers[name](...args),
    metadataCache: {
      on: (name, fn) => (handlers[name] = fn),
      getFileCache: (file) => app.caches[file.path] || null,
      getFirstLinkpathDest: (path) => ({ path: path + ".md" }),
    },
    caches: {},
    // The app reads the properties again after it changes them.
    fileManager: {
      processFrontMatter: async (file, fn) => {
        const properties = { ...app.caches[file.path]?.frontmatter };
        fn(properties);
        app.properties(file.path, properties);
      },
    },
    // properties sets the properties of a note as the app reads them.
    properties(path, frontmatter) {
      app.caches[path] = { ...app.caches[path], frontmatter };
      handlers.changed({ path });
    },
    // file returns a note as the app holds it, with when it was changed and its size.
    file: (path) => ({
      path,
      basename: path.split("/").at(-1).replace(/\.md$/, ""),
      stat: { mtime: app.times[path] || 1, size: app.files[path].length },
    }),
    folders: [],
    vault: {
      getAllLoadedFiles: () => app.folders.map((path) => Object.assign(new obsidian.TFolder(), { path })),
      on: (name, fn) => (handlers[name] = fn),
      getMarkdownFiles: () => Object.keys(app.files).map(app.file),
      configDir: ".obsidian",
      adapter: {
        exists: async (path) => path in app.stored,
        read: async (path) => app.stored[path],
        write: async (path, text) => (app.stored[path] = text),
        remove: async (path) => delete app.stored[path],
        // The app refuses to rename onto a file that is there.
        rename: async (from, to) => {
          if (to in app.stored) throw new Error("Destination file already exists!");
          app.stored[to] = app.stored[from];
          delete app.stored[from];
        },
      },
      // The app leaves the mark at the start of a file out of what it reads, though not out of process.
      read: async (file) => app.files[file.path].replace(/^\uFEFF/, ""),
      cachedRead: async (file) => app.files[file.path].replace(/^\uFEFF/, ""),
      process: async (file, fn) => (app.files[file.path] = fn(app.files[file.path])),
    },
  };
  return app;
}

// obsidian is the part of the obsidian module the plugin uses.
const obsidian = {
  Plugin: class {
    constructor(saved = null) {
      const manifest = { id: "slop-chop", version: "1.0.0", dir: ".obsidian/plugins/slop-chop" };
      Object.assign(this, { commands: [], app: newApp(), saved, manifest });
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
    registerView(type, make) {
      this.app.makers[type] = make;
    }
    addStatusBarItem() {
      return (this.statusEl = document.createElement("div"));
    }
    registerEditorExtension(extension) {
      this.extension = extension;
    }
  },
  PluginSettingTab: class {
    constructor(app) {
      this.app = app;
      this.containerEl = document.createElement("div");
    }
  },
  ItemView: class {
    constructor(leaf) {
      this.leaf = leaf;
      this.contentEl = document.body.createDiv();
    }
  },
  Platform: { isMobile: false },
  Keymap: { isModEvent: (event) => Boolean(event && event.ctrlKey) },
  setIcon: () => {},
  TFolder: class {},
  normalizePath: (path) => path.replace(/^\/+|\/+$/g, ""),
  AbstractInputSuggest: class {
    constructor(app, inputEl) {
      inputEl.suggest = this;
    }
    close() {}
  },
  Modal: class {
    constructor(app) {
      this.app = app;
      this.keys = {};
      this.scope = { register: (mods, key, fn) => (this.keys[[...mods, key].join("+")] = fn) };
      this.contentEl = document.createElement("div");
      this.modalEl = this.contentEl;
    }
    setTitle() {}
    open() {
      obsidian.opened = this;
      document.body.append(this.contentEl);
      this.onOpen();
    }
    close() {
      this.onClose();
      this.contentEl.remove();
      obsidian.opened = null;
    }
  },
  Setting,
  Notice: class {
    constructor(body, ms) {
      this.body = body;
      this.ms = ms;
      this.buttons = body instanceof window.Node ? body.all("button") : [];
      this.message = body instanceof window.Node ? body.firstChild.textContent : body;
      notices.push(this.message);
      shown.push(this);
    }
    hide() {}
  },
  MarkdownView,
  editorInfoField: StateField.define({ create: () => null, update: (info) => info }),
  getLinkpath: (link) => link.split("#", 1)[0],
};

const load = Module._load;
Module._load = (name, ...rest) => (name === "obsidian" ? obsidian : load(name, ...rest));

// PRELUDE gives a node thread the message functions a Web Worker has.
const PRELUDE = `
const { parentPort } = require("node:worker_threads");
globalThis.self = globalThis;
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

module.exports = { obsidian, notices, shown, Editor, MarkdownView, ThreadWorker, until };
