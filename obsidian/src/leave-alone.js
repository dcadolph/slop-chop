/* The part of the settings page about what to leave alone: excluded folders and ignored tells. */
"use strict";

const { AbstractInputSuggest, Modal, Setting, TFolder, normalizePath } = require("obsidian");
const { plural } = require("./chop");

// foldersOf returns the paths of the folders in the vault, in order, without the vault itself.
function foldersOf(app) {
  return app.vault
    .getAllLoadedFiles()
    .filter((f) => f instanceof TFolder && f.path !== "/")
    .map((f) => f.path)
    .sort((a, b) => a.localeCompare(b));
}

// FolderSuggest offers the folders of the vault under a text box. choose hears the one picked.
class FolderSuggest extends AbstractInputSuggest {
  constructor(app, inputEl, skip, choose) {
    super(app, inputEl);
    Object.assign(this, { vaultApp: app, skip, choose });
  }

  getSuggestions(query) {
    const part = query.trim().toLowerCase();
    return foldersOf(this.vaultApp).filter((path) => path.toLowerCase().includes(part) && !this.skip(path));
  }

  renderSuggestion(path, el) {
    el.setText(path);
  }

  selectSuggestion(path) {
    this.close();
    this.choose(path);
  }
}

// drawFolders fills the row of excluded folders: a box to add one, and the folders under it. The box
// stays put as the list changes, so several can be added in a row.
function drawFolders(row, plugin) {
  row.setClass("slop-chop-tall");
  const covered = (path) => plugin.settings.excluded.some((f) => path === f || path.startsWith(f + "/"));
  const problem = row.settingEl.createDiv({ cls: "slop-chop-problem", attr: { role: "status" } });
  const list = row.settingEl.createDiv({ cls: "slop-chop-folders" });
  const save = async (folders) => {
    plugin.settings.excluded = folders;
    draw();
    await plugin.saveSettings();
  };
  const draw = () => {
    list.empty();
    for (const folder of plugin.settings.excluded) {
      new Setting(list).setName(folder).addExtraButton((button) =>
        button
          .setIcon("x")
          .setTooltip(`Check “${folder}” again`)
          .onClick(() => save(plugin.settings.excluded.filter((f) => f !== folder))),
      );
    }
  };
  row.addText((text) => {
    const add = async (typed) => {
      const path = normalizePath(typed.trim());
      if (!typed.trim()) return;
      if (covered(path)) {
        problem.setText(`“${path}” is already left alone.`);
        return;
      }
      if (!foldersOf(plugin.app).includes(path)) {
        problem.setText(`There is no folder named “${path}”.`);
        return;
      }
      text.setValue("");
      problem.setText("");
      // A folder takes the place of the ones inside it.
      const kept = plugin.settings.excluded.filter((f) => !f.startsWith(path + "/"));
      await save([...kept, path].sort((a, b) => a.localeCompare(b)));
    };
    text.setPlaceholder("Add a folder");
    text.inputEl.setAttribute("aria-label", "Add a folder to exclude");
    text.onChange(() => problem.setText(""));
    text.inputEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) add(text.getValue());
    });
    new FolderSuggest(plugin.app, text.inputEl, covered, add);
  });
  draw();
}

// ConfirmClear asks before every ignored tell comes back.
class ConfirmClear extends Modal {
  constructor(app, count, clear) {
    super(app);
    Object.assign(this, { count, clear });
  }

  onOpen() {
    this.setTitle("Clear all ignored tells?");
    this.contentEl.createEl("p", { text: `${plural(this.count, "tell")} you ignored will show again. This cannot be undone.` });
    const row = this.contentEl.createDiv({ cls: "modal-button-container" });
    row.createEl("button", { text: "Clear all", cls: "mod-warning" }).addEventListener("click", () => {
      this.close();
      this.clear();
    });
    row.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
  }

  onClose() {
    this.contentEl.empty();
  }
}

// drawIgnored fills the row of ignored tells: how many there are, and the button that clears them.
function drawIgnored(row, plugin) {
  const { ignores } = plugin;
  let button;
  const draw = () => {
    const count = ignores.count();
    const notes = plural(ignores.paths(), "note");
    row.setDesc(count > 0 ? `${plural(count, "tell")} in ${notes}.` : "None.");
    button.setDisabled(count === 0);
  };
  row.addButton((made) => {
    button = made.setButtonText("Clear all").onClick(() =>
      new ConfirmClear(plugin.app, ignores.count(), () => {
        ignores.clear();
        draw();
        plugin.recheck();
      }).open(),
    );
  });
  draw();
}

module.exports = { drawFolders, drawIgnored };
