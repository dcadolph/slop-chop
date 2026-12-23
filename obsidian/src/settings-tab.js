/* The settings page. */
"use strict";

const { PluginSettingTab, Setting } = require("obsidian");
const { addFolders, addIgnored } = require("./leave-alone");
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
  }

  // display builds the page. The engine knows the presets and the spellings, so their menus fill
  // in once it answers.
  display() {
    const { containerEl } = this;
    this.hide();
    containerEl.empty();
    const { settings } = this.plugin;

    new Setting(containerEl).setName("Try it").setDesc("Hover over an underline to see why it is there.");
    const box = containerEl.createDiv({ cls: "slop-chop-sample" });
    this.removeSample = addSample(box, this.plugin.marker.sampleExtension());

    const presetNote = "How hard a chop cuts.";
    const preset = new Setting(containerEl).setName("Preset").setDesc(presetNote);
    const spelling = new Setting(containerEl).setName("Spelling").setDesc("Rewrite words spelled the other way.");
    const presetMenu = this.addMenu(preset, "preset", settings.preset ? [[settings.preset, settings.preset]] : []);
    const spellingMenu = this.addMenu(
      spelling,
      "dialect",
      settings.dialect ? [[settings.dialect, sentence(settings.dialect)]] : [["", "Leave as is"]],
    );

    this.addSwitch(
      "Underline as I write",
      "Marks stock phrasing in the note and beside the scroll bar. A solid mark can be fixed, and a dotted one needs you.",
      "underline",
    );
    this.addSwitch("Show the score in the status bar", "Click it to open the panel.", "statusBar");
    this.addSwitch("Always review first", "Lists what a chop would change, so you can leave some out.", "alwaysReview");
    this.addSwitch("Show the chop", "Strikes out the old words before the new ones land.", "showChop");
    this.addSwitch("Offer to chop what I paste", "Shows a small button under a paste with three or more tells it can fix.", "offerPaste");

    new Setting(containerEl).setName("Voice").setHeading();
    this.addList("Always keep", "Words and phrases to leave alone, one per line.", "voiceKeep", "robust regression", parseWords);
    this.addList(
      "Prefer",
      "Your own swaps, one per line. Leave the right side empty to cut the word.",
      "voicePrefer",
      "utilize => use\nvery =>",
      parsePairs,
    );
    this.addList("Avoid", "Words of your own to flag, one per line.", "voiceAvoid", "synergy", parseWords);

    new Setting(containerEl).setName("Leave alone").setHeading();
    addFolders(containerEl, this.plugin);
    addIgnored(containerEl, this.plugin);

    this.plugin.choices().then(
      ({ presets, dialects }) => {
        const describe = () => {
          const name = settings.preset;
          const known = presets.find((p) => p.name === name);
          const missing = name && !known;
          preset.setDesc(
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
        presetMenu(options, describe);
        describe();
        spellingMenu([["", "Leave as is"], ...dialects.map((d) => [d, sentence(d)])]);
      },
      (err) => preset.setDesc("The engine did not start: " + ((err && err.message) || err)),
    );
  }

  // hide takes down the sample when the page closes.
  hide() {
    if (this.removeSample) this.removeSample();
    this.removeSample = null;
  }

  // addSwitch adds a toggle bound to a setting.
  addSwitch(name, desc, key) {
    const { settings } = this.plugin;
    new Setting(this.containerEl)
      .setName(name)
      .setDesc(desc)
      .addToggle((toggle) =>
        toggle.setValue(settings[key]).onChange(async (on) => {
          settings[key] = on;
          await this.plugin.saveSettings();
        }),
      );
  }

  // addMenu adds a dropdown bound to a setting and returns a function that replaces its options.
  addMenu(setting, key, options) {
    const { settings } = this.plugin;
    let menu;
    let changed = () => {};
    const fill = (next, onChanged = () => {}) => {
      changed = onChanged;
      menu.selectEl.empty();
      for (const [value, label] of next) menu.addOption(value, label);
      menu.setValue(settings[key]);
    };
    setting.addDropdown((dropdown) => {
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

  // addList adds a box with one entry per line, and says under it which lines it cannot read.
  // The rest of the lines still count.
  addList(name, desc, key, example, parse) {
    const { settings } = this.plugin;
    const setting = new Setting(this.containerEl).setName(name).setDesc(desc).setClass("slop-chop-list");
    const problem = this.containerEl.createDiv({ cls: "slop-chop-problem", attr: { role: "status" } });
    const report = () => problem.setText(parse(settings[key]).problems.join(" "));
    setting.addTextArea((area) => {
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
  }
}

module.exports = { SlopChopSettingTab };
