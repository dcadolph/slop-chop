# slop-chop for Obsidian

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/dcadolph/slop-chop-obsidian/HEAD/pictures/chop-dark.png">
  <img alt="A note in the middle of a chop, with its stock phrases struck out and the panel beside it at a score of 100" src="https://raw.githubusercontent.com/dcadolph/slop-chop-obsidian/HEAD/pictures/chop-light.png">
</picture>

Underlines stock AI phrasing as you write.
Hover over a line to see why it is there, and fix it in a click.
Chop the whole note at once, see every change, and take it all back with one undo.

**Your text never leaves the vault.** The rules engine ships inside the plugin and runs on your computer. There is no account, no AI model, and no network request. The same note gives the same result every time.

![A pasted paragraph scores 95, one click chops it to 0, and one undo brings it back. Then 8 notes of a vault are picked, reviewed, and chopped together](https://raw.githubusercontent.com/dcadolph/slop-chop-obsidian/HEAD/pictures/clip.gif)

## Use it

### Underlines

A solid line can be fixed for you. A dotted line needs you. Hover to see the reason, then **Fix** it, **Ignore** it there, or **Always keep** the word.

Marks beside the scroll bar show where in the note they are, wider and stronger where there are more. Click one to go there.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/dcadolph/slop-chop-obsidian/HEAD/pictures/marks-dark.png">
  <img alt="A note with stock phrases underlined and a popover open on the word delve, with buttons to fix, ignore, or always keep it" src="https://raw.githubusercontent.com/dcadolph/slop-chop-obsidian/HEAD/pictures/marks-light.png">
</picture>

### The panel

The scissors in the ribbon open it, and so does the score in the status bar. It lists every tell in the note in front: the ones a chop can fix, the ones that need you, and small cleanup. Click one to jump to it. From the keyboard, up and down move, Enter jumps, F fixes, I ignores, and Esc goes back to the note.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/dcadolph/slop-chop-obsidian/HEAD/pictures/panel-dark.png">
  <img alt="The slop-chop panel beside a note, with its score, the Chop button, and the tells in groups" src="https://raw.githubusercontent.com/dcadolph/slop-chop-obsidian/HEAD/pictures/panel-light.png">
</picture>

### Chop

**Chop note** fixes everything it can in one undo step. **Chop selection** does the same for the text you selected. **Show changes** then lists each change, with a button to put it back. To pick the changes first, use **Review and chop note**.

A chop changes only the words it fixes. It never touches code, properties, math, tags, link targets, or headings.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/dcadolph/slop-chop-obsidian/HEAD/pictures/changes-dark.png">
  <img alt="The list of changes after a chop, with the old words struck through, the new words beside them, and a Put back button on each" src="https://raw.githubusercontent.com/dcadolph/slop-chop-obsidian/HEAD/pictures/changes-light.png">
</picture>

### Chop what you paste

Paste something with three or more tells it can fix, and a small button under it offers to chop just that. It goes away when you type, and nothing changes unless you click it.

### Scan the vault

**Scan vault** ranks your notes by score, so you can see where to start. It reads your notes and changes none of them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/dcadolph/slop-chop-obsidian/HEAD/pictures/scan-dark.png">
  <img alt="A table of notes ranked by score, with the number of tells and words in each" src="https://raw.githubusercontent.com/dcadolph/slop-chop-obsidian/HEAD/pictures/scan-light.png">
</picture>

Then pick the worst ones and choose **Review and chop**. You see every change in every note first, and nothing happens until you press the button. **By change** groups the same swap across all the notes, so one click stops a swap you do not want everywhere. **Undo all** puts it all back, for 7 days or until your next vault chop, even after a restart. For that long the plugin keeps the replaced words in its own folder in your vault.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/dcadolph/slop-chop-obsidian/HEAD/pictures/review-dark.png">
  <img alt="The review window before a vault chop, with the picked notes on the left and every change in one of them on the right, each with a checkbox" src="https://raw.githubusercontent.com/dcadolph/slop-chop-obsidian/HEAD/pictures/review-light.png">
</picture>

### Leave a note alone

Add the property `slop-chop: off` to a note, or run **Toggle checking for this note**. A preset name there, such as `slop-chop: plain`, uses that preset for that note. Whole folders go in the settings.

Every command is in the command palette under "slop-chop", and none has a hotkey until you give it one under Settings, Hotkeys.

## Settings

| Setting | What it does |
|---|---|
| Preset | Sets how hard a chop cuts. |
| Spelling | Rewrites words to the spelling you pick. It is off at first. |
| Underline as I write | Turns the marks in the note and beside the scroll bar on or off. |
| Show the score in the status bar | Turns that item on or off. |
| Always review first | Lists the changes before every chop. It is off at first. |
| Show the chop | Strikes out the old words before the new ones land. It is on at first. |
| Offer to chop what I paste | Shows a small button under a paste it can fix. It is on at first. |
| Voice | Holds the words to always keep, your own swaps, and your own words to flag. |
| Leave alone | Holds the folders to skip and the tells you ignored. |

## Limits

- The score measures how dense a note is with stock phrasing. It is not proof of who wrote it.
- The rules are for English.
- Some swaps will not suit your sentence. Look over the changes, and put back the ones you do not like.
- Reading view shows no underlines and no marks beside the scroll bar. The panel still lists the tells there.
- Desktop only for now, on Obsidian 1.4.10 or later.

## Install

In Obsidian, open Settings, Community plugins, Browse, and search for "slop-chop".

To install by hand, download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/dcadolph/slop-chop-obsidian/releases/latest) into `<vault>/.obsidian/plugins/slop-chop/`, then turn the plugin on under Community plugins.

## About

The plugin is part of [slop-chop](https://slop-chop.com), which also runs on the command line, in other editors, and on the web. This repo holds the plugin's source in `src/` and the rules engine's Go source in `engine/go/`, copied from the [main repo](https://github.com/dcadolph/slop-chop) at each release. `npm ci` and `npm run build` make the `main.js` that ships. Every release file can be checked with `gh attestation verify main.js --repo dcadolph/slop-chop-obsidian`.

MIT licensed.
