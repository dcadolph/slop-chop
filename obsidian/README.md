# slop-chop for Obsidian

Underlines stock AI phrasing in your notes, says why, and fixes it in a click, with the same
engine as slop-chop.com running on your computer. Desktop only. Your text never leaves the vault.

## Build

From the repo root:

```
make obsidian
```

This builds the wasm engine, gzips it, and bundles it with the plugin source into
`obsidian/dist/`: a self-contained `main.js` plus `styles.css`, `manifest.json`, and `versions.json`. The
plugin decodes the engine in memory and runs it in a Web Worker, so it never reads the
filesystem and a long note never blocks typing. Test the built plugin with
`npm ci --prefix obsidian`, then `npm test --prefix obsidian`.

Obsidian reviews and installs the plugin from
[dcadolph/slop-chop-obsidian](https://github.com/dcadolph/slop-chop-obsidian). `make obsidian-repo`
stages that repo: the plugin source, the packed engine, and the Go source of the engine. Its own
workflow builds, checks, and attests each release from those files, so change them here.

## Install

Copy the contents of `obsidian/dist/` into your vault's plugins folder:

```
<vault>/.obsidian/plugins/slop-chop/
```

Then turn on slop-chop under Settings, Community plugins.

## Use

### Underlines

Stock phrasing is underlined as you write. A solid line can be fixed for you, and
a dotted one needs you. Hover to see why, then **Fix** it, **Ignore** it there, or **Always keep**
the word. Commands do the same from the keyboard, and jump to the next or previous tell.

Marks beside the scroll bar show where in the note they are, wider and stronger where there are
more. Click one to go there.

### Panel

The scissors ribbon icon opens it, and so does the score in the status bar. It shows
the score of the note in front and lists every tell: the ones a chop can fix, the ones that need
you, and small cleanup. Click one to jump to it and see why. From the keyboard, up and down move,
Enter jumps, F fixes, I ignores, and Esc goes back to the note.

### Chop note

The button in the panel, or the "slop-chop: Chop note" command, chops the whole
note.

### Chop selection

The "slop-chop: Chop selection" command chops the selected text and
nothing outside it. Bind it to a hotkey under Settings, Hotkeys.

### Review and chop note

Lists every change first, each with a checkbox. Untick the ones you do
not want, then chop. Space ticks, and Cmd or Ctrl with Enter chops. The **Review** button in the
panel does the same.

### Chop what you paste

After a paste of 25 words or more with at least three tells it can fix, a small button under it offers
to chop the paste and nothing else. It goes away at the next key or click, or after 10 seconds.
**Chop last paste** is a command too, and works for as long as the pasted text stands. Turn the
button off under **Offer to chop what I paste**.

### Scan vault

Ranks the notes of the vault by score in a tab of its own, and changes none of them.
A row opens its note. The results are saved, so the next scan reads only the notes that changed.

### Chop many notes

Pick up to 25 notes in the scan, by hand or with **Pick worst 10**, and choose **Review and chop**.
A window lists every change in every note with a checkbox, and nothing changes before you press its
button. A note that changed since the review is left alone.

**By change** lists each swap once, with how many places it is made in. Untick one to stop it in
every note, or open it to see its places. Right opens a row and left closes it.

**Undo all** puts back every note that was not edited since, and **Show changes** puts back one note
or one change. Both work for 7 days or until your next vault chop, also after a restart, and
**Undo last vault chop** is a command too. For that long the plugin keeps the replaced words, with a
few words on each side, in `last-chop.json` in its own folder in the vault. **Forget it** deletes them.

### What a chop leaves alone

A chop changes only the words it fixes, in one undo step. The notice says how many tells it
fixed, how the slop score moved, and how many need you. **Show changes** lists each change with
a button to put it back, and **Undo** takes them all back. With the panel open it says all this
there, and says so when every change was out of sight. In a note that still scores 25 or more,
**Go to the first** takes you to the first tell that needs your own words.

A chop never changes code, properties, math, tags, link targets, or headings. Other notes link
to a heading by its text, so a reworded heading would break those links.

After an install or an update, one notice says that the underlines are there and offers to turn
them off. It shows once.

## Leave a note alone

Add the property `slop-chop: off` to a note and it is not checked. The "slop-chop: Toggle checking
for this note" command writes it for you. A preset name there, such as `slop-chop: plain`, uses that
preset for that note. To leave whole folders alone, list them in the settings. You can still chop
such a note yourself.

## Store page

`obsidian/store/` holds the README and the pictures people see in the plugin store. The release
workflow copies them into the plugin repo, so change them here.

## Settings

| Setting                          | What it does                                                                                       |
|----------------------------------|----------------------------------------------------------------------------------------------------|
| Preset                           | Sets how hard a chop cuts.                                                                         |
| Spelling                         | Rewrites words to American or British spelling. It is off at first.                                |
| Underline as I write             | Turns the marks in the note and beside the scroll bar on or off.                                   |
| Show the score in the status bar | Turns that item on or off.                                                                         |
| Always review first              | Lists the changes before every chop. It is off at first.                                           |
| Show the chop                    | Strikes out the old words before the new ones land. It is on at first.                             |
| Offer to chop what I paste       | Shows a small button under a paste it can fix. It is on at first.                                  |
| Voice                            | Holds the words to always keep, your own swaps, and your own words to flag.                        |
| Leave alone                      | Holds the excluded folders and the count of tells you ignored, with a button to clear them all.    |

The three voice lists are the same as in the [command line and web app](https://slop-chop.com/VOICE.html).
