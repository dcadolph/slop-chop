/* The popover on a tell: the swap, the reason, and what to do about it. It uses plain page calls,
   and the document of the view, so it works in a window popped out of the app. */
"use strict";

const { clip, keepable, swap } = require("./tell");

// buildPopover returns the popover for tells that share a spot, the main one first. actions has
// fix, ignore, and keep, which take the view and a tell, canIgnore, which takes the view, and
// linked, which says why a tell in a heading cannot be fixed here, or returns nothing.
function buildPopover(view, tells, actions, close) {
  const doc = view.dom.ownerDocument;
  const add = (parent, tag, className, text = "") => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    el.textContent = text;
    parent.append(el);
    return el;
  };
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
  for (const tell of tells) addTell(add, add(root, "section", "slop-chop-tell"), view, tell, actions, close);
  return root;
}

// addTell fills in one tell.
function addTell(add, section, view, tell, actions, close) {
  const { finding } = tell;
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
  add(section, "p", "slop-chop-reason", finding.reason);

  const linked = replacement !== undefined && finding.heading ? actions.linked(view, tell) : "";
  if (linked) add(section, "p", "slop-chop-linked", linked);
  const row = add(section, "div", "slop-chop-buttons");
  const button = (label, className, run) => {
    const el = add(row, "button", className, label);
    el.type = "button";
    el.addEventListener("click", () => {
      close();
      run(view, tell);
    });
  };
  if (replacement !== undefined && !linked) button("Fix", "mod-cta", actions.fix);
  if (actions.canIgnore(view)) button("Ignore", "", actions.ignore);
  const word = keepable(finding);
  if (word) button(`Always keep “${clip(word)}”`, "", actions.keep);
}

module.exports = { buildPopover };
