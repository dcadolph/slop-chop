/* The popover on a tell: the swap, the reason, and what to do about it. It uses plain page calls,
   and the document of the view, so it works in a window popped out of the app. */
"use strict";

const { clip, keepable, swap } = require("./tell");

// maker returns a function that adds an element of a page to a parent.
function maker(doc) {
  return (parent, tag, className, text = "") => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    el.textContent = text;
    parent.append(el);
    return el;
  };
}

// buildPopover returns the popover for tells that share a spot, the main one first. actions has
// fix and ignore, which take the view and a list of tells, keep, which takes the view and a tell,
// canIgnore, which takes the view, and linked, which says why a tell in a heading cannot be fixed here, or returns nothing.
function buildPopover(view, tells, actions, close) {
  const doc = view.dom.ownerDocument;
  const add = maker(doc);
  const root = doc.createElement("div");
  root.className = "slop-chop-popover";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", "Why this is marked");
  root.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });
  const here = {
    fix: (list) => actions.fix(view, list),
    ignore: (list) => actions.ignore(view, list),
    keep: (tell) => actions.keep(view, tell),
    linked: (tell) => actions.linked(view, tell),
    canIgnore: actions.canIgnore(view),
  };
  for (const tell of tells) {
    const section = add(root, "section", "slop-chop-tell");
    addSwap(add, section, tell);
    addChoices(add, section, [tell], here, close);
  }
  return root;
}

// addSwap shows what a fix would do to the match, or the match alone.
function addSwap(add, section, { finding }) {
  const { match, replacement } = swap(finding);
  const head = add(section, "div", "slop-chop-swap");
  if (replacement === undefined) {
    add(head, "span", "", clip(match));
  } else if (replacement.trim() === "") {
    head.append("Cut ");
    add(head, "del", "", clip(match));
  } else {
    add(head, "span", "slop-chop-was", clip(match));
    head.append(" → ");
    add(head, "strong", "", clip(replacement));
  }
}

// fixable reports whether tells can be fixed from one button. A heading is only ever fixed by itself.
function fixable(tells) {
  const [{ finding }] = tells;
  return finding.replacement !== undefined && !finding.ignored && !(finding.heading && tells.length > 1);
}

// addChoices adds why a tell is one and the buttons for it, or for every place of the same tell.
// actions has fix, ignore, and unignore, which take the tells, keep and linked, which take one, and
// canIgnore. before runs ahead of what a button does.
function addChoices(add, section, tells, actions, before = () => {}) {
  const [tell] = tells;
  const { finding } = tell;
  const { replacement } = finding;
  add(section, "p", "slop-chop-reason", finding.reason);
  const all = tells.length > 1 ? ` all ${tells.length}` : "";
  const linked = replacement !== undefined && finding.heading && !finding.ignored ? actions.linked(tell) : "";
  if (linked) add(section, "p", "slop-chop-linked", linked);
  const row = add(section, "div", "slop-chop-buttons");
  const button = (label, className, run) => {
    const el = add(row, "button", className, label);
    el.type = "button";
    el.addEventListener("click", () => {
      before();
      run();
    });
  };
  if (finding.ignored) {
    button(`Stop ignoring${all}`, "", () => actions.unignore(tells));
    return;
  }
  if (fixable(tells) && !linked) button(`Fix${all}`, "mod-cta", () => actions.fix(tells));
  if (actions.canIgnore) button(`Ignore${all}`, "", () => actions.ignore(tells));
  const word = keepable(finding);
  if (word) button(`Always keep “${clip(word)}”`, "", () => actions.keep(tell));
}

module.exports = { addChoices, addSwap, buildPopover, fixable, maker };
