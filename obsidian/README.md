# slop-chop for Obsidian

Chop AI slop from your notes with the same engine as slop-chop.com, running locally in the
app. Desktop only. Your text never leaves the vault.

## Build

From the repo root:

```
make obsidian
```

This builds the wasm engine, gzips it, and bundles it with the plugin source into
`obsidian/dist/`: a self-contained `main.js` plus `styles.css`, `manifest.json`, and `versions.json`. The
plugin decodes the engine in memory and runs it in a Web Worker, so it never reads the
filesystem and a long note never blocks typing. Test the built plugin with
`npm ci --prefix obsidian`, then `npm test --prefix obsidian`. Releases are built and attested by the release workflow in
[dcadolph/slop-chop-obsidian](https://github.com/dcadolph/slop-chop-obsidian).

## Install

Copy the contents of `obsidian/dist/` into your vault's plugins folder:

```
<vault>/.obsidian/plugins/slop-chop/
```

Then turn on slop-chop under Settings, Community plugins.

## Use

- **Underlines.** Stock phrasing is underlined as you write. A solid line can be fixed for you, and
  a dotted one needs you. Hover to see why, then **Fix** it, **Ignore** it there, or **Always keep**
  the word. Commands do the same from the keyboard, and jump to the next or previous tell.
- **Panel.** The scissors ribbon icon opens it, and so does the score in the status bar. It shows
  the score of the note in front and lists every tell: the ones a chop can fix, the ones that need
  you, and small cleanup. Click one to jump to it and see why. From the keyboard, up and down move,
  Enter jumps, F fixes, I ignores, and Esc goes back to the note.
- **Chop note.** The button in the panel, or the "slop-chop: Chop note" command, chops the whole
  note.
- **Chop selection.** The "slop-chop: Chop selection" command chops the selected text and
  nothing outside it. Bind it to a hotkey under Settings, Hotkeys.
- **Review and chop note.** Lists every change first, each with a checkbox. Untick the ones you do
  not want, then chop. Space ticks, and Cmd or Ctrl with Enter chops. The **Review** button in the
  panel does the same.

A chop changes only the words it fixes, in one undo step. The notice says how many tells it
fixed, how the slop score moved, and how many need you. **Show changes** lists each change with
a button to put it back, and **Undo** takes them all back.

A chop never changes code, properties, math, tags, link targets, or headings. Other notes link
to a heading by its text, so a reworded heading would break those links.

## Leave a note alone

Add the property `slop-chop: off` to a note and it is not checked. The "slop-chop: Toggle checking
for this note" command writes it for you. A preset name there, such as `slop-chop: plain`, uses that
preset for that note. To leave whole folders alone, list them in the settings. You can still chop
such a note yourself.

## Settings

- **Preset** sets how hard a chop cuts.
- **Spelling** rewrites words to American or British spelling. It is off at first.
- **Underline as I write** turns the marks on or off.
- **Show the score in the status bar** turns that item on or off.
- **Always review first** lists the changes before every chop. It is off at first.
- **Voice** holds the words to always keep, your own swaps, and your own words to flag, the same
  three lists as the [command line and web app](https://slop-chop.com/VOICE.html).
- **Leave alone** holds the excluded folders and the count of tells you ignored, with a button to
  clear them all.
