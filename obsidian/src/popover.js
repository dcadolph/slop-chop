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
// fix, ignore, and keep, which take the view and a tell, canIgnore, which takes the view, and
// linked, which says why a tell in a heading cannot be fixed here, or returns nothing.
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
    fix: (tell) => actions.fix(view, tell),
    ignore: (tell) => actions.ignore(view, tell),
    keep: (tell) => actions.keep(view, tell),
    linked: (tell) => actions.linked(view, tell),
    canIgnore: actions.canIgnore(view),
  };
  for (const tell of tells) {
    const section = add(root, "section", "slop-chop-tell");
    addSwap(add, section, tell);
    addChoices(add, section, tell, here, close);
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

// addChoices adds why a tell is one and the buttons for it. actions has fix, ignore, keep, and
// linked, which take the tell, and canIgnore. before runs ahead of what a button does.
function addChoices(add, section, tell, actions, before = () => {}) {
  const { finding } = tell;
  const { replacement } = finding;
  add(section, "p", "slop-chop-reason", finding.reason);
  const linked = replacement !== undefined && finding.heading ? actions.linked(tell) : "";
  if (linked) add(section, "p", "slop-chop-linked", linked);
  const row = add(section, "div", "slop-chop-buttons");
  const button = (label, className, run) => {
    const el = add(row, "button", className, label);
    el.type = "button";
    el.addEventListener("click", () => {
      before();
      run(tell);
    });
  };
  if (replacement !== undefined && !linked) button("Fix", "mod-cta", actions.fix);
  if (actions.canIgnore) button("Ignore", "", actions.ignore);
  const word = keepable(finding);
  if (word) button(`Always keep “${clip(word)}”`, "", actions.keep);
}

module.exports = { addChoices, addSwap, buildPopover, maker };
