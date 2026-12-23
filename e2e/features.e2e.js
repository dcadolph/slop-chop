// Drives the worker engine, share links, the compact hero fold, the output diff, the
// score breakdown, and file drop plus download in Chromium.
"use strict";

const fs = require("fs");

const { chromium } = require("playwright");

const { BASE, log, launch, waitForApp } = require("./helpers");

async function main() {
  const browser = await launch(chromium);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // Step 1: engine boots in the worker, version tag populated.
  await page.goto(BASE, { waitUntil: "load" });
  await waitForApp(page);
  const engineTag = await page.textContent("#sc-engine");
  if (!/engine v?\d/.test(engineTag)) throw new Error("engine tag missing: " + engineTag);
  log("worker engine booted:", JSON.stringify(engineTag.trim()));

  // Step 2: hero compact, chopper visible above a 900px fold.
  const inBox = await page.locator("#sc-in").boundingBox();
  if (inBox.y > 820) throw new Error("input pane below the fold: " + inBox.y);
  log("input pane top:", Math.round(inBox.y), "(fold at 900)");

  // Step 3: output diff marks paint under what changed.
  const outMarks = await page.locator("#sc-out-marks mark").count();
  if (outMarks < 4) throw new Error("output diff marks missing: " + outMarks);
  log("output diff marks:", outMarks);

  // Step 4: the score chip opens a breakdown whose numbers match the findings bar.
  await page.click("#sc-score");
  const pop = await page.evaluate(() => ({
    visible: !document.getElementById("sc-score-pop").hidden,
    tells: document.getElementById("sc-pop-tells").textContent,
    density: document.getElementById("sc-pop-density").textContent,
    count: document.getElementById("sc-findings-count").textContent,
  }));
  if (!pop.visible) throw new Error("score popover did not open");
  if (pop.tells + " tells" !== pop.count) throw new Error("popover tells mismatch: " + JSON.stringify(pop));
  await page.keyboard.press("Escape");
  if (!(await page.evaluate(() => document.getElementById("sc-score-pop").hidden))) {
    throw new Error("escape did not close score popover");
  }
  log("score breakdown:", pop.tells, "tells |", pop.density);

  // Step 4a: the breakdown explains the whole score. A weighing-heavy text scores on a part
  // the popover once left out, so its rows must name it and add up to the chip's number.
  const sampleBeforeWeighing = await page.inputValue("#sc-in");
  await page.fill(
    "#sc-in",
    "On the one hand the plan is cheap. On the other hand it is slow. At the same time it is " +
      "simple. On balance it cuts both ways. In the end it matters as well.",
  );
  await page.waitForTimeout(400);
  await page.click("#sc-score");
  const parts = await page.evaluate(() => {
    const value = Number(document.getElementById("sc-score").textContent.replace(/\D+/g, ""));
    const pop = document.getElementById("sc-score-pop");
    let sum = 0;
    const rows = [];
    for (const dd of pop.querySelectorAll(".sc-score-stats dd")) {
      if (dd.parentElement.hidden || !dd.previousElementSibling) continue;
      const m = dd.textContent.match(/(?:adds|adding) (\d+)/);
      if (m) sum += Number(m[1]);
      rows.push(dd.previousElementSibling.textContent + ": " + dd.textContent);
    }
    const total = document.getElementById("sc-pop-total-row");
    return { value, sum, rows, totalHidden: !total || total.hidden, total: total ? total.textContent : "" };
  });
  await page.keyboard.press("Escape");
  if (!parts.rows.some((r) => r.startsWith("Weighing: adds"))) {
    throw new Error("weighing part missing from the breakdown: " + JSON.stringify(parts));
  }
  if (parts.value === 0 || (parts.totalHidden && parts.sum !== parts.value)) {
    throw new Error("breakdown rows do not add up to the score: " + JSON.stringify(parts));
  }
  if (!parts.totalHidden && !parts.total.includes(String(parts.sum))) {
    throw new Error("total line does not name the parts' sum: " + JSON.stringify(parts));
  }
  await page.fill("#sc-in", sampleBeforeWeighing);
  await page.waitForTimeout(400);
  log("breakdown reconciles:", parts.sum, "of", parts.value, "|", parts.rows.join(" | "));

  // Step 4a2: a clean text with one bad part says so, and Show it brings that part into view.
  const plain = ("The kettle is on. Ana left the keys under the blue pot, and the dog 🐈 has been fed. " +
    "Bring the ladder back on Friday, and tell Ben that the gate still sticks.\n\n").repeat(80);
  const slop = ("In summary, community gardens play a pivotal role in our town. Moreover, we leverage a " +
    "robust plan to foster connection, and we delve into every bed with care.\n\n").repeat(8);
  await page.fill("#sc-in", plain + slop + plain);
  await page.waitForFunction(() => !document.getElementById("sc-pop-part").hidden);
  await page.click("#sc-score");
  await page.click("#sc-pop-part-show");
  const part = await page.evaluate(() => {
    const el = document.getElementById("sc-in");
    return {
      picked: el.value.slice(el.selectionStart, el.selectionEnd),
      top: el.scrollTop / (el.scrollHeight - el.clientHeight),
      closed: document.getElementById("sc-score-pop").hidden,
      title: document.getElementById("sc-score").title,
    };
  });
  if (!part.closed || !part.picked.includes("pivotal role") || part.top < 0.35 || part.top > 0.65) {
    throw new Error("Show it missed the worst part: " + JSON.stringify(part));
  }
  if (!/^Mostly clean\. One part scores \d+\./.test(part.title)) {
    throw new Error("chip title does not name the worst part: " + part.title);
  }
  await page.fill("#sc-in", sampleBeforeWeighing);
  await page.waitForFunction(() => document.getElementById("sc-pop-part").hidden);
  await page.waitForTimeout(400);
  log("worst part:", part.title);

  // Step 4b: each chip is colored by the band the engine reports. The thresholds below are
  // the test's own copy, an outside check on the engine rather than a second source for it.
  const chips = await page.evaluate(() => ({
    before: document.getElementById("sc-score").className,
    beforeValue: Number(document.getElementById("sc-score").textContent.replace(/\D+/g, "")),
    after: document.getElementById("sc-score-after").className,
    afterValue: Number(document.getElementById("sc-score-after").textContent.replace(/\D+/g, "")),
  }));
  const band = (v) => (v < 25 ? "low" : v < 55 ? "mid" : "high");
  for (const [cls, v] of [[chips.before, chips.beforeValue], [chips.after, chips.afterValue]]) {
    if (!cls.split(/\s+/).includes("sc-score-" + band(v))) {
      throw new Error("chip " + v + " colored " + JSON.stringify(cls) + ", want sc-score-" + band(v));
    }
  }
  log("score chips colored by engine band:", chips.beforeValue, band(chips.beforeValue), "->",
    chips.afterValue, band(chips.afterValue));

  // Step 4c: the findings bar says how many tells the chop rewrote and how many it left for
  // the author, and the after chip never claims a drop that did not happen.
  const readSplit = () =>
    page.evaluate(() => ({
      text: document.getElementById("sc-findings-split").textContent,
      title: document.getElementById("sc-score-after").title,
    }));
  const allFixed = await readSplit();
  if (!/^: \d+ fixed, none left$/.test(allFixed.text) || !/, down from \d+\.$/.test(allFixed.title)) {
    throw new Error("sample split or chip title wrong: " + JSON.stringify(allFixed));
  }
  const sampleText = await page.inputValue("#sc-in");
  await page.fill("#sc-in", "The best part? It just works.");
  await page.waitForTimeout(400);
  const leftOver = await readSplit();
  if (leftOver.text !== ": 0 fixed, 1 left for you" ||
      !leftOver.title.includes("unchanged: what is left needs your judgment")) {
    throw new Error("flag-only split or chip title wrong: " + JSON.stringify(leftOver));
  }
  await page.fill("#sc-in", sampleText);
  await page.waitForTimeout(400);
  log("findings split:", JSON.stringify(allFixed.text), "then", JSON.stringify(leftOver.text));

  // Step 5: the main thread stays free during a giant chop.
  const big = "In summary, a robust—seamless—plan; it works. ".repeat(2000);
  await page.evaluate((t) => {
    const el = document.getElementById("sc-in");
    el.value = t;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, big);
  await page.waitForTimeout(500);
  const t0 = Date.now();
  await page.evaluate(() => 1 + 1);
  const mainThreadMs = Date.now() - t0;
  if (mainThreadMs > 1500) throw new Error("main thread blocked: " + mainThreadMs + "ms");
  await page.waitForFunction(
    () => document.getElementById("sc-out").value.length > 10000,
    { timeout: 90000 },
  );
  log("main thread free during big chop:", mainThreadMs + "ms");

  // Step 6 (probe): typing mid-chop drops the stale result, newest wins.
  await page.fill("#sc-in", "");
  await page.evaluate((t) => {
    const el = document.getElementById("sc-in");
    el.value = t;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, big);
  await page.waitForTimeout(200);
  await page.fill("#sc-in", "Just a robust little line.");
  await page.waitForFunction(
    () => document.getElementById("sc-out").value === "Just a solid little line.",
    { timeout: 90000 },
  );
  log("stale chop dropped, newest paint wins: ok");

  // Step 7: share link round-trip in a fresh page, keys excluded.
  await page.click("#sc-settings-btn");
  await page.selectOption("#sc-rw-provider", "anthropic");
  await page.fill("#sc-rw-key", "sk-ant-secret-stays-home");
  await page.fill("#sc-block-words", "flywheel");
  await page.waitForTimeout(300);
  const href = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem("slop-chop-settings-v1"));
    delete state.rwKey;
    delete state.rwOKey;
    const bytes = new TextEncoder().encode(JSON.stringify(state));
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    const enc = btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    return location.origin + location.pathname + "#s=" + enc;
  });
  const b64 = href.split("#s=")[1].replaceAll("-", "+").replaceAll("_", "/");
  const decoded = Buffer.from(b64, "base64").toString("utf8");
  if (decoded.includes("secret")) throw new Error("key leaked into share link");

  const page2 = await browser.newPage();
  await page2.goto(href, { waitUntil: "load" });
  await waitForApp(page2);
  const received = await page2.evaluate(() => ({
    blockWords: document.getElementById("sc-block-words").value,
    key: document.getElementById("sc-rw-key").value,
    hash: location.hash,
  }));
  if (received.blockWords !== "flywheel") throw new Error("shared settings not applied");
  if (received.key !== "") throw new Error("key crossed the link");
  if (received.hash !== "") throw new Error("hash not cleaned from url");
  await page2.close();
  log("share link round-trip, key excluded: ok");

  // Step 8 (probe): a mangled share hash degrades to a normal visit.
  const page3 = await browser.newPage();
  await page3.goto(BASE + "#s=%%%not-base64%%%", { waitUntil: "load" });
  await waitForApp(page3);
  await page3.close();
  log("mangled share hash still boots: ok");

  // Step 8b: the Share button copies a link that reopens the same text, chopped.
  const shareCtx = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  const page4 = await shareCtx.newPage();
  await page4.goto(BASE, { waitUntil: "load" });
  await waitForApp(page4);
  const shareText = "In summary, the heist is robust—very robust.";
  await page4.fill("#sc-in", shareText);
  await page4.click("#sc-share-text");
  const textHref = await page4.evaluate(() => navigator.clipboard.readText());
  if (!/#t=[A-Za-z0-9_-]+$/.test(textHref)) throw new Error("share link malformed: " + textHref);
  const page5 = await shareCtx.newPage();
  await page5.goto(textHref, { waitUntil: "load" });
  await waitForApp(page5);
  const got = await page5.evaluate(() => ({
    in: document.getElementById("sc-in").value,
    out: document.getElementById("sc-out").value,
    hash: location.hash,
  }));
  if (got.in !== shareText) throw new Error("shared text not loaded: " + JSON.stringify(got.in));
  if (got.out.includes("—") || /in summary/i.test(got.out)) throw new Error("shared text not chopped");
  if (got.hash !== "") throw new Error("text hash not cleaned from url");
  await shareCtx.close();
  log("text share link round-trip: ok");

  // Step 9: a dropped file shows the hint, loads, chops, and reports its name.
  await page.click("#sc-drawer-close");
  await page.evaluate(() => {
    const editor = document.getElementById("sc-in").closest(".sc-editor");
    const dt = new DataTransfer();
    dt.items.add(new File(["In summary, it is robust—very robust."], "notes.md", { type: "text/markdown" }));
    editor.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
    if (!editor.classList.contains("sc-dropping")) throw new Error("drop hint missing on dragenter");
    editor.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
    if (editor.classList.contains("sc-dropping")) throw new Error("drop hint stuck after drop");
  });
  await page.waitForFunction(
    () => document.getElementById("sc-out").value === "It is solid, very solid.",
    { timeout: 30000 },
  );
  const dropStatus = await page.textContent("#sc-status");
  if (!dropStatus.includes("notes.md")) throw new Error("drop status missing name: " + dropStatus);
  log("file drop chopped notes.md: ok");

  // Step 10: Download saves the chopped pane under the dropped file's name.
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#sc-download"),
  ]);
  if (download.suggestedFilename() !== "notes.md") {
    throw new Error("download name: " + download.suggestedFilename());
  }
  const saved = fs.readFileSync(await download.path(), "utf8");
  if (saved !== "It is solid, very solid.") {
    throw new Error("download content mismatch: " + JSON.stringify(saved));
  }
  log("download saved as notes.md with chopped text: ok");

  // Step 11 (probe): a binary file is turned away and the panes keep what they had.
  await page.evaluate(() => {
    const editor = document.getElementById("sc-in").closest(".sc-editor");
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array([0, 159, 146, 150])], "photo.png", { type: "image/png" }));
    editor.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await page.waitForFunction(
    () => (document.getElementById("sc-status").textContent || "").includes("binary"),
    { timeout: 5000 },
  );
  const inputKept = await page.inputValue("#sc-in");
  if (!inputKept.includes("In summary")) throw new Error("binary drop clobbered the input");
  log("binary drop refused, input kept: ok");

  // Step 12: the service worker takes control and precaches the engine.
  await page.waitForFunction(
    () => navigator.serviceWorker && Boolean(navigator.serviceWorker.controller),
    { timeout: 15000 },
  );
  const cachedWasm = await page.evaluate(async () => {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      if (await cache.match("assets/slop-chop.wasm")) return true;
    }
    return false;
  });
  if (!cachedWasm) throw new Error("wasm not precached");
  log("service worker controls page, wasm precached: ok");

  // Step 13: the whole app boots and chops with the network gone.
  await page.context().setOffline(true);
  await page.reload({ waitUntil: "load" });
  await waitForApp(page);
  await page.fill("#sc-in", "In summary, offline chops are robust.");
  await page.waitForFunction(
    () => document.getElementById("sc-out").value === "Offline chops are solid.",
    { timeout: 30000 },
  );
  await page.context().setOffline(false);
  log("offline reload chopped with no network: ok");

  // Step 14: phone-width layout: no sideways scroll, drawer and score breakdown fit
  // the viewport as fixed sheets.
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await phone.goto(BASE, { waitUntil: "load" });
  await waitForApp(phone);
  const sideways = await phone.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (sideways > 0) throw new Error("horizontal overflow at 390px: " + sideways);
  await phone.click("#sc-settings-btn");
  const drawerBox = await phone.locator("#sc-drawer").boundingBox();
  if (!drawerBox || drawerBox.y < 0 || drawerBox.y + drawerBox.height > 844) {
    throw new Error("drawer does not fit the phone viewport: " + JSON.stringify(drawerBox));
  }
  await phone.click("#sc-drawer-close");
  await phone.click("#sc-score");
  const popBox = await phone.locator("#sc-score-pop").boundingBox();
  if (!popBox || popBox.y < 0 || popBox.y + popBox.height > 844) {
    throw new Error("score popover does not fit the phone viewport: " + JSON.stringify(popBox));
  }
  await phone.close();
  log("phone layout: drawer and score sheet fit 390x844: ok");

  // Step 11: a finding explains itself on a tap, and Keep makes it never fire again.
  await page.fill("#sc-in", "The plan is robust.");
  await page.waitForTimeout(400);
  await page.click("#sc-findings summary");
  await page.click("#sc-findings-list li:first-child");
  const why = await page.textContent("#sc-findings-list li.open .sc-find-why");
  if (!/plainer word/.test(why)) throw new Error("why line missing or wrong: " + why);
  await page.click("#sc-findings-list li.open .sc-keep");
  await page.waitForTimeout(400);
  const kept = await page.evaluate(() => ({
    box: document.getElementById("sc-findings").hidden,
    keep: document.getElementById("sc-voice-keep").value,
  }));
  if (!kept.box) throw new Error("finding still shown after Keep");
  if (!/robust/.test(kept.keep)) throw new Error("keep list did not gain the word: " + kept.keep);
  await page.evaluate(() => {
    document.getElementById("sc-voice-keep").value = "";
  });
  log("finding explains itself and Keep silences it: ok");

  if (errors.length) throw new Error("page errors: " + errors.join(" | "));
  await browser.close();
  console.log("FEATURES SUITE PASS");
}

main().catch((err) => {
  console.error("FEATURES SUITE FAIL:", err.message);
  process.exit(1);
});
