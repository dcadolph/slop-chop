/* The settings page. */
"use strict";

const { PluginSettingTab, Setting } = require("obsidian");
const { drawFolders, drawIgnored } = require("./leave-alone");
const { addSample } = require("./sample");
const { parsePairs, parseWords } = require("./settings");

// sentence returns text with a capital first letter.
function sentence(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// SlopChopSettingTab is the plugin's page in the settings window.
class SlopChopSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
    this.cleanups = [];
  }

  // getSettingDefinitions declares the page, which is how the app draws it and how its search finds a
  // setting. The app asks once as the plugin loads, so the engine is left alone until a row is drawn.
  getSettingDefinitions() {
    return [
      { name: "Try it", desc: "Hover over an underline to see why it is there.", searchable: false, render: (row) => this.drawSample(row) },
      { name: "Preset", desc: "How hard a chop cuts.", aliases: ["strength", "plain English"], render: (row) => this.drawPreset(row) },
      {
        name: "Spelling",
        desc: "Rewrite words spelled the other way.",
        aliases: ["American", "British", "dialect"],
        render: (row) => this.drawSpelling(row),
      },
      this.toggle(
        "Underline as I write",
        "Marks stock phrasing in the note and beside the scroll bar. A solid mark can be fixed, and a dotted one needs you.",
        "underline",
      ),
      this.toggle("Show the score in the status bar", "Click it to open the panel.", "statusBar"),
      this.toggle("Always review first", "Lists what a chop would change, so you can leave some out.", "alwaysReview"),
      this.toggle("Show the chop", "Strikes out the old words before the new ones land.", "showChop"),
      this.toggle("Offer to chop what I paste", "Shows a small button under a paste with three or more tells it can fix.", "offerPaste"),
      {
        type: "group",
        heading: "Voice",
        items: [
          this.list("Always keep", "Words and phrases to leave alone, one per line.", "voiceKeep", "robust regression", parseWords),
          this.list(
            "Prefer",
            "Your own swaps, one per line. Leave the right side empty to cut the word.",
            "voicePrefer",
            "utilize => use\nvery =>",
            parsePairs,
          ),
          this.list("Avoid", "Words of your own to flag, one per line.", "voiceAvoid", "synergy", parseWords),
        ],
      },
      {
        type: "group",
        heading: "Leave alone",
        items: [
          {
            name: "Excluded folders",
            desc: "Notes in these folders are not checked. You can still chop one yourself.",
            render: (row) => drawFolders(row, this.plugin),
          },
          { name: "Ignored tells", render: (row) => drawIgnored(row, this.plugin) },
        ],
      },
    ];
  }

  // display builds the same page in an app older than 1.13, which knows nothing of declared settings.
  display() {
    const { containerEl } = this;
    this.hide();
    containerEl.empty();
    const draw = ({ name, desc = "", render }) => {
      const done = render(new Setting(containerEl).setName(name).setDesc(desc));
      if (done) this.cleanups.push(done);
    };
    for (const item of this.getSettingDefinitions()) {
      if (item.type !== "group") {
        draw(item);
        continue;
      }
      new Setting(containerEl).setName(item.heading).setHeading();
      item.items.forEach(draw);
    }
  }

  // hide takes down what display put up when the page closes.
  hide() {
    this.cleanups.splice(0).forEach((done) => done());
  }

  // drawSample adds the box to try the settings in, and returns what takes it down.
  drawSample(row) {
    row.setClass("slop-chop-tall");
    return addSample(row.settingEl.createDiv({ cls: "slop-chop-sample" }), this.plugin.marker.sampleExtension());
  }

  // drawPreset adds the menu of presets, which the engine fills in once it answers.
  drawPreset(row) {
    const { settings } = this.plugin;
    const fill = this.addMenu(row, "preset", settings.preset ? [[settings.preset, settings.preset]] : []);
    this.plugin.choices().then(
      ({ presets }) => {
        const describe = () => {
          const name = settings.preset;
          const known = presets.find((p) => p.name === name);
          const missing = name && !known;
          row.setDesc(
            missing
              ? `"${name}" no longer exists. Pick another, or chops will not run.`
              : known
                ? known.about
                : "Flags stock phrasing and swaps only the plainest cases.",
          );
        };
        const options = [["", "Default"], ...presets.map((p) => [p.name, sentence(p.name)])];
        if (settings.preset && !presets.some((p) => p.name === settings.preset)) {
          options.push([settings.preset, `${settings.preset} (missing)`]);
        }
        fill(options, describe);
        describe();
      },
      (err) => row.setDesc("The engine did not start: " + ((err && err.message) || err)),
    );
  }

  // drawSpelling adds the menu of spellings. The row above says so when the engine does not start.
  drawSpelling(row) {
    const { dialect } = this.plugin.settings;
    const fill = this.addMenu(row, "dialect", dialect ? [[dialect, sentence(dialect)]] : [["", "Leave as is"]]);
    this.plugin.choices().then(
      ({ dialects }) => fill([["", "Leave as is"], ...dialects.map((d) => [d, sentence(d)])]),
      () => {},
    );
  }

  // toggle declares a switch bound to a setting.
  toggle(name, desc, key) {
    const render = (row) => {
      const { settings } = this.plugin;
      row.addToggle((toggle) =>
        toggle.setValue(settings[key]).onChange(async (on) => {
          settings[key] = on;
          await this.plugin.saveSettings();
        }),
      );
    };
    return { name, desc, render };
  }

  // addMenu adds a dropdown bound to a setting and returns a function that replaces its options.
  addMenu(row, key, options) {
    const { settings } = this.plugin;
    let menu;
    let changed = () => {};
    const fill = (next, onChanged = () => {}) => {
      changed = onChanged;
      menu.selectEl.empty();
      for (const [value, label] of next) menu.addOption(value, label);
      menu.setValue(settings[key]);
    };
    row.addDropdown((dropdown) => {
      menu = dropdown;
      fill(options);
      dropdown.onChange(async (value) => {
        settings[key] = value;
        changed();
        await this.plugin.saveSettings();
      });
    });
    return fill;
  }

  // list declares a box with one entry per line, which says under it the lines it cannot read. The rest
  // of the lines still count.
  list(name, desc, key, example, parse) {
    const render = (row) => {
      const { settings } = this.plugin;
      row.setClass("slop-chop-list").setClass("slop-chop-tall");
      const problem = row.settingEl.createDiv({ cls: "slop-chop-problem", attr: { role: "status" } });
      const report = () => problem.setText(parse(settings[key]).problems.join(" "));
      row.addTextArea((area) => {
        area.inputEl.rows = 4;
        area.inputEl.setAttribute("aria-label", name);
        area
          .setPlaceholder(example)
          .setValue(settings[key])
          .onChange(async (value) => {
            settings[key] = value;
            report();
            await this.plugin.saveSettings();
          });
      });
      report();
    };
    return { name, desc, render };
  }
}

module.exports = { SlopChopSettingTab };
