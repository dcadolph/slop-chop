/* Which notes are checked, and with which preset: a property in the note, and the folders the writer
   excluded. */
"use strict";

// PROPERTY is the note property that turns checking off or names a preset.
const PROPERTY = "slop-chop";

// DEFAULT is how a note with no property outside every excluded folder is treated.
const DEFAULT = { off: "", preset: "", unknown: "" };

// isOff reports whether a value of the property turns checking off.
function isOff(value) {
  return value === false || (typeof value === "string" && /^(off|false)$/i.test(value.trim()));
}

// nameIn returns the preset a value of the property asks for, or nothing when it asks for none.
function nameIn(value) {
  if (value === undefined || value === null || value === true || isOff(value)) return "";
  const name = String(value).trim();
  return /^(on|true)$/i.test(name) ? "" : name;
}

// Scope answers for the notes of a vault.
class Scope {
  // constructor takes the app, a function that returns the saved settings, and one that resolves
  // with the names of the presets.
  constructor(app, settings, presets) {
    Object.assign(this, { app, settings, presets });
    this.names = null;
  }

  // property returns the value of the property in a note, as the app last read it.
  property(file) {
    const cache = file && this.app.metadataCache.getFileCache(file);
    return cache && cache.frontmatter ? cache.frontmatter[PROPERTY] : undefined;
  }

  // excluded reports whether a path is in an excluded folder.
  excluded(path) {
    return this.settings().excluded.some((folder) => path.startsWith(folder + "/"));
  }

  // of returns how a note is treated. off is "folder", "note", or nothing. preset is the one the note
  // asks for, and unknown is what it asks for that is no preset.
  of(file) {
    if (!file) return DEFAULT;
    if (this.excluded(file.path)) return { ...DEFAULT, off: "folder" };
    const value = this.property(file);
    if (isOff(value)) return { ...DEFAULT, off: "note" };
    const name = nameIn(value);
    if (!name || !this.names) return DEFAULT;
    const preset = this.names.find((n) => n.toLowerCase() === name.toLowerCase());
    return preset ? { ...DEFAULT, preset } : { ...DEFAULT, unknown: name };
  }

  // sign returns a text that differs when a note is to be treated differently.
  sign(file) {
    return file ? JSON.stringify([this.excluded(file.path), this.property(file)]) : "";
  }

  // learn resolves once the preset names are known.
  async learn() {
    this.names ||= await this.presets();
  }

  // ready resolves once of can answer in full for a note, which takes the preset names if the note
  // asks for one.
  async ready(file) {
    if (nameIn(this.property(file))) await this.learn();
  }

  // rename has the excluded folders follow a folder that moved, and reports whether one did.
  rename(from, to) {
    const settings = this.settings();
    const moved = settings.excluded.map((f) => (f === from || f.startsWith(from + "/") ? to + f.slice(from.length) : f));
    if (moved.every((f, i) => f === settings.excluded[i])) return false;
    settings.excluded = [...new Set(moved)];
    return true;
  }

  // set turns checking of a note on or off in its properties. Turning it on leaves a preset alone.
  set(file, on) {
    return this.app.fileManager.processFrontMatter(file, (properties) => {
      if (!on) properties[PROPERTY] = "off";
      else if (isOff(properties[PROPERTY])) delete properties[PROPERTY];
    });
  }
}

module.exports = { PROPERTY, Scope };
