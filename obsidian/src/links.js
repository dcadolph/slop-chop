/* Who links to a heading. Rewording a heading breaks those links, so a fix asks here first. */
"use strict";

const { getLinkpath } = require("obsidian");

// plain folds a heading to letters and digits, since a link may leave out its marks and links.
function plain(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

// decoded undoes the escapes of a Markdown link, and leaves a stray percent sign alone.
function decoded(link) {
  try {
    return decodeURIComponent(link);
  } catch {
    return link;
  }
}

// headingAt returns the text of the heading that position at of a document sits in.
function headingAt(doc, at) {
  const line = doc.lineAt(at);
  const marked = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line.text);
  if (marked) return marked[1];
  // The other style is a paragraph with a line of = or - under it.
  const edge = /^[\s>]*(?:=+|-+)?\s*$/;
  let first = line.number;
  let last = line.number;
  while (first > 1 && !edge.test(doc.line(first - 1).text)) first--;
  while (last < doc.lines && !edge.test(doc.line(last + 1).text)) last++;
  const lines = [];
  for (let n = first; n <= last; n++) lines.push(doc.line(n).text.trim());
  return lines.join(" ");
}

// linkedNote says why the heading at a place in a document is not ours to fix, or nothing when no
// link needs it.
function linkedNote(app, file, doc, at) {
  const count = countLinks(app, file, headingAt(doc, at));
  if (count === 0) return "";
  const where = count === null ? "Other notes may link here." : `Linked from ${count} ${count === 1 ? "place" : "places"}.`;
  return `${where} Rename it with Obsidian so the links follow.`;
}

// countLinks returns how many links and embeds in the vault point at a heading of file, nested
// ones such as [[Note#A#B]] included. It returns null while the app is still reading the vault,
// when nobody can say.
function countLinks(app, file, heading) {
  const want = plain(heading);
  let count = 0;
  for (const source of app.vault.getMarkdownFiles()) {
    const cache = app.metadataCache.getFileCache(source);
    if (!cache) return null;
    for (const { link } of [...(cache.links || []), ...(cache.embeds || []), ...(cache.frontmatterLinks || [])]) {
      const at = link.indexOf("#");
      if (at < 0 || !decoded(link.slice(at + 1)).split("#").some((part) => plain(part) === want)) continue;
      const path = decoded(getLinkpath(link));
      const target = path ? app.metadataCache.getFirstLinkpathDest(path, source.path) : source;
      if (target && target.path === file.path) count++;
    }
  }
  return count;
}

module.exports = { linkedNote };
