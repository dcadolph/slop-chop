/* slop-chop web app: runs the rules engine in the browser via WASM. Text never
   leaves the page. Loaded on every page, boots only where #sc-app exists. */
(() => {
  "use strict";

  const STORE_KEY = "slop-chop-settings-v1";
  // MAX_SHARE_TEXT keeps result links short enough for chat apps and address bars.
  const MAX_SHARE_TEXT = 4000;
  const SAMPLE =
    "First and foremost, hello. It is important to note that my name is Inigo Montoya. " +
    "Furthermore, you killed my father. In conclusion, prepare to die.";

  /* The service worker caches the page and the engine, so the chopper keeps working
     with no network. Best-effort: without it the online site is unchanged. */
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register(new URL("sw.js", document.baseURI)).catch(() => {});
  }

  let engineReady = null;
  let engineVersion = "";
  let defaults = null;
  let presetNames = [];
  let worker = null;
  let callSeq = 0;
  const pendingCalls = new Map();

  /* callEngine sends one call to the worker and resolves with its raw result. */
  function callEngine(fn, arg) {
    return new Promise((resolve, reject) => {
      const id = ++callSeq;
      pendingCalls.set(id, { resolve, reject });
      worker.postMessage({ id, fn, arg });
    });
  }

  /* loadEngine boots the engine in a Web Worker, so a giant paste chops off the main
     thread and typing never freezes. Resolves once the worker reports its globals. */
  function loadEngine() {
    if (engineReady) return engineReady;
    engineReady = new Promise((resolve, reject) => {
      worker = new Worker(new URL("assets/worker.js", document.baseURI));
      worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === "ready") {
          defaults = JSON.parse(m.defaults);
          presetNames = JSON.parse(m.presets);
          engineVersion = m.version;
          resolve();
          return;
        }
        if (m.type === "fail") {
          reject(new Error(m.error));
          return;
        }
        const call = pendingCalls.get(m.id);
        if (!call) return;
        pendingCalls.delete(m.id);
        if (m.error) call.reject(new Error(m.error));
        else call.resolve(m.result);
      };
      worker.onerror = (e) => reject(new Error(e.message || "engine worker failed to start"));
    });
    return engineReady;
  }

  /* emptyProfile is the shape used when the built-in defaults are switched off. */
  function emptyProfile() {
    return {
      charReplace: {},
      phraseReplace: {},
      wordReplace: {},
      regexReplace: {},
      flagPatterns: {},
      blockWords: [],
      allow: [],
    };
  }

  /* parseLines splits a textarea into trimmed, non-empty lines. */
  function parseLines(text) {
    return text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  }

  /* parsePairs turns "from => to" lines into a map. A line without the separator
     maps to an empty replacement, which the engine treats as a deletion. */
  function parsePairs(text) {
    const out = {};
    for (const line of parseLines(text)) {
      const i = line.indexOf("=>");
      const from = (i < 0 ? line : line.slice(0, i)).trim();
      const to = i < 0 ? "" : line.slice(i + 2).trim();
      if (from) out[from] = to;
    }
    return out;
  }

  function dedupe(arr) {
    return [...new Set(arr)];
  }

  /* encodeShare packs a settings object into a URL-safe base64 string. */
  function encodeShare(state) {
    const bytes = new TextEncoder().encode(JSON.stringify(state));
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  }

  /* decodeShare unpacks a shared settings string, or returns null when it does not
     parse, so a mangled link degrades to a normal visit. */
  function decodeShare(encoded) {
    try {
      const bin = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"));
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const state = JSON.parse(new TextDecoder().decode(bytes));
      return state && typeof state === "object" ? state : null;
    } catch {
      return null;
    }
  }

  /* readShareHash returns the settings carried in the page URL, if any. */
  function readShareHash() {
    const m = /[#&]s=([A-Za-z0-9_-]+)/.exec(location.hash);
    return m ? decodeShare(m[1]) : null;
  }

  /* readShareText returns the text carried in the page URL by a result link, if any. */
  function readShareText() {
    const m = /[#&]t=([A-Za-z0-9_-]+)/.exec(location.hash);
    const state = m ? decodeShare(m[1]) : null;
    return state && typeof state.t === "string" ? state.t : null;
  }

  /* diffOps runs a Myers diff over two token lists. It returns [op, token] pairs where
     0 keeps a token, 1 adds one, and -1 drops one, or null when the lists diverge past
     the cap and a diff would not help anyone. */
  function diffOps(a, b) {
    const N = a.length;
    const M = b.length;
    const MAX = Math.min(N + M, 1500);
    const OFF = MAX;
    const V = new Int32Array(2 * MAX + 2);
    const trace = [];
    let D = 0;
    found: {
      for (; D <= MAX; D++) {
        trace.push(V.slice());
        for (let k = -D; k <= D; k += 2) {
          let x;
          if (k === -D || (k !== D && V[OFF + k - 1] < V[OFF + k + 1])) x = V[OFF + k + 1];
          else x = V[OFF + k - 1] + 1;
          let y = x - k;
          while (x < N && y < M && a[x] === b[y]) {
            x++;
            y++;
          }
          V[OFF + k] = x;
          if (x >= N && y >= M) break found;
        }
      }
      return null;
    }
    const ops = [];
    let x = N;
    let y = M;
    for (let d = D; d > 0; d--) {
      const Vp = trace[d];
      const k = x - y;
      let prevK;
      if (k === -d || (k !== d && Vp[OFF + k - 1] < Vp[OFF + k + 1])) prevK = k + 1;
      else prevK = k - 1;
      const prevX = Vp[OFF + prevK];
      const prevY = prevX - prevK;
      while (x > prevX && y > prevY) {
        x--;
        y--;
        ops.push([0, b[y]]);
      }
      if (x === prevX) {
        y--;
        ops.push([1, b[y]]);
      } else {
        x--;
        ops.push([-1, a[x]]);
      }
    }
    while (x > 0 && y > 0) {
      x--;
      y--;
      ops.push([0, b[y]]);
    }
    while (y > 0) {
      y--;
      ops.push([1, b[y]]);
    }
    while (x > 0) {
      x--;
      ops.push([-1, a[x]]);
    }
    return ops.reverse();
  }

  /* tokens splits text into words and whitespace runs, both kept, so a diff rebuilds
     the text byte for byte. */
  function tokens(text) {
    return text.split(/(\s+)/).filter((t) => t !== "");
  }

  /* hasFiles reports whether a drag carries files, as opposed to dragged text, which
     the textarea already handles on its own. */
  function hasFiles(e) {
    return Boolean(e.dataTransfer && e.dataTransfer.types && e.dataTransfer.types.includes("Files"));
  }

  /* A file dropped outside the pane would replace the page with the file. Swallow the
     default anywhere the chopper is present, so a near miss costs nothing. */
  document.addEventListener("dragover", (e) => {
    if (hasFiles(e) && document.getElementById("sc-app")) e.preventDefault();
  });
  document.addEventListener("drop", (e) => {
    if (hasFiles(e) && document.getElementById("sc-app")) e.preventDefault();
  });

  /* App wires one #sc-app element to the engine. */
  function boot(root) {
    const $ = (id) => root.querySelector("#" + id);
    const input = $("sc-in");
    const marks = $("sc-marks");
    const output = $("sc-out");
    const outMarks = $("sc-out-marks");
    const score = $("sc-score");
    const scoreAfter = $("sc-score-after");
    const status = $("sc-status");
    const copyBtn = $("sc-copy");
    const shareTextBtn = $("sc-share-text");
    const downloadBtn = $("sc-download");
    const clearBtn = $("sc-clear");
    const findingsBox = $("sc-findings");
    const findingsCount = $("sc-findings-count");
    const findingsSplit = $("sc-findings-split");
    const findingsList = $("sc-findings-list");
    const drawer = $("sc-drawer");
    const burger = $("sc-settings-btn");
    const closeBtn = $("sc-drawer-close");
    const engineTag = $("sc-engine");

    const controls = {
      useDefaults: $("sc-use-defaults"),
      splitSemicolons: $("sc-split-semicolons"),
      collapseSpaces: $("sc-collapse-spaces"),
      blockWords: $("sc-block-words"),
      wordSwaps: $("sc-word-swaps"),
      phraseSwaps: $("sc-phrase-swaps"),
      charSwaps: $("sc-char-swaps"),
      regexSwaps: $("sc-regex-swaps"),
      flagPatterns: $("sc-flag-patterns"),
      allow: $("sc-allow"),
      voiceKeep: $("sc-voice-keep"),
      voicePrefer: $("sc-voice-prefer"),
      voiceAvoid: $("sc-voice-avoid"),
      rwProvider: $("sc-rw-provider"),
      rwKey: $("sc-rw-key"),
      rwModel: $("sc-rw-model"),
      rwURL: $("sc-rw-url"),
      rwOModel: $("sc-rw-omodel"),
      rwOKey: $("sc-rw-okey"),
      rwTone: $("sc-rw-tone"),
      rwVerify: $("sc-rw-verify"),
    };
    const rewriteBtn = $("sc-rewrite");
    const restoreBtn = $("sc-restore");

    /* ruleOutput stashes the rules output across a model rewrite, so Restore can put
       it back when the model's version loses. */
    let ruleOutput = null;

    function dialectValue() {
      const checked = root.querySelector('input[name="sc-dialect"]:checked');
      return checked ? checked.value : "";
    }

    function selectedPresets() {
      return [...root.querySelectorAll(".sc-preset:checked")].map((el) => el.value);
    }

    /* settingsState snapshots the raw control values for storage. */
    function settingsState() {
      return {
        useDefaults: controls.useDefaults.checked,
        splitSemicolons: controls.splitSemicolons.checked,
        collapseSpaces: controls.collapseSpaces.checked,
        dialect: dialectValue(),
        presets: selectedPresets(),
        blockWords: controls.blockWords.value,
        wordSwaps: controls.wordSwaps.value,
        phraseSwaps: controls.phraseSwaps.value,
        charSwaps: controls.charSwaps.value,
        regexSwaps: controls.regexSwaps.value,
        flagPatterns: controls.flagPatterns.value,
        allow: controls.allow.value,
        voiceKeep: controls.voiceKeep.value,
        voicePrefer: controls.voicePrefer.value,
        voiceAvoid: controls.voiceAvoid.value,
        rwProvider: controls.rwProvider.value,
        rwKey: controls.rwKey.value,
        rwModel: controls.rwModel.value,
        rwURL: controls.rwURL.value,
        rwOModel: controls.rwOModel.value,
        rwOKey: controls.rwOKey.value,
        rwTone: controls.rwTone.value,
        rwVerify: controls.rwVerify.checked,
      };
    }

    function saveSettings() {
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(settingsState()));
      } catch {
        /* Storage can be unavailable; settings then live for the page only. */
      }
    }

    function loadSettings() {
      try {
        return JSON.parse(localStorage.getItem(STORE_KEY)) || null;
      } catch {
        return null;
      }
    }

    function applySettings(s) {
      // A fresh visit gets the cleaver preset, the pack that rewrites the buzzwords the
      // default profile only flags. A saved presets array, even an empty one, wins.
      const presets = s.presets || ["cleaver"];
      controls.useDefaults.checked = s.useDefaults !== false;
      controls.splitSemicolons.checked = s.splitSemicolons !== false;
      controls.collapseSpaces.checked = s.collapseSpaces !== false;
      controls.blockWords.value = s.blockWords || "";
      controls.wordSwaps.value = s.wordSwaps || "";
      controls.phraseSwaps.value = s.phraseSwaps || "";
      controls.charSwaps.value = s.charSwaps || "";
      controls.regexSwaps.value = s.regexSwaps || "";
      controls.flagPatterns.value = s.flagPatterns || "";
      controls.allow.value = s.allow || "";
      controls.voiceKeep.value = s.voiceKeep || "";
      controls.voicePrefer.value = s.voicePrefer || "";
      controls.voiceAvoid.value = s.voiceAvoid || "";
      controls.rwProvider.value = s.rwProvider || "";
      controls.rwKey.value = s.rwKey || "";
      controls.rwModel.value = s.rwModel || "";
      controls.rwURL.value = s.rwURL || "";
      controls.rwOModel.value = s.rwOModel || "";
      controls.rwOKey.value = s.rwOKey || "";
      controls.rwTone.value = s.rwTone || "";
      controls.rwVerify.checked = s.rwVerify !== false;
      syncRewriteUI();
      const radio = root.querySelector('input[name="sc-dialect"][value="' + (s.dialect || "") + '"]');
      if (radio) radio.checked = true;
      for (const el of root.querySelectorAll(".sc-preset")) {
        el.checked = presets.includes(el.value);
      }
    }

    /* buildProfile merges the defaults under the voice under the user's rules, so an entry
       in the rules panel wins, then the voice, then the defaults, matching how the CLI
       layers project over voice over preset over default. */
    function buildProfile() {
      const base = controls.useDefaults.checked && defaults ? defaults : emptyProfile();
      const v = voiceMaps();
      return {
        charReplace: { ...base.charReplace, ...parsePairs(controls.charSwaps.value) },
        phraseReplace: {
          ...base.phraseReplace,
          ...v.preferPhrases,
          ...parsePairs(controls.phraseSwaps.value),
        },
        wordReplace: {
          ...(base.wordReplace || {}),
          ...v.preferWords,
          ...parsePairs(controls.wordSwaps.value),
        },
        regexReplace: { ...(base.regexReplace || {}), ...parsePairs(controls.regexSwaps.value) },
        flagPatterns: { ...(base.flagPatterns || {}), ...parsePairs(controls.flagPatterns.value) },
        blockWords: dedupe([...(base.blockWords || []), ...parseLines(controls.blockWords.value)]),
        // A voice's avoid list flags a word however it is capitalized, the blockAlways rule
        // the CLI maps a voice file's avoid list to.
        blockAlways: dedupe([...(base.blockAlways || []), ...v.avoid]),
        allow: dedupe([...(base.allow || []), ...v.keep, ...parseLines(controls.allow.value)]),
        collapseSpaces: controls.collapseSpaces.checked,
        splitSemicolons: controls.splitSemicolons.checked,
        // Carry the boolean passes the field-by-field rebuild would otherwise drop, so the
        // default demo runs article correction like every other surface instead of silently
        // off. Missing on a from-scratch profile stays false, matching a bare engine profile.
        fixArticles: !!base.fixArticles,
        protectQuotes: !!base.protectQuotes,
        dialect: dialectValue(),
        tone: parseLines(controls.rwTone.value),
      };
    }

    /* voiceMaps reads the Your voice panel into profile-shaped pieces: keep and avoid as
       lists, and prefer split into single-word swaps and multi-word phrase rewrites, the
       same split the CLI voice loader makes. */
    function voiceMaps() {
      const prefer = parsePairs(controls.voicePrefer.value);
      const preferWords = {};
      const preferPhrases = {};
      for (const [from, to] of Object.entries(prefer)) {
        if (from.trim().split(/\s+/).length === 1) preferWords[from] = to;
        else preferPhrases[from] = to;
      }
      return {
        keep: parseLines(controls.voiceKeep.value),
        avoid: parseLines(controls.voiceAvoid.value),
        preferWords,
        preferPhrases,
      };
    }

    /* syncRewriteUI shows the fields for the picked provider and the Rewrite button
       once the provider is usable. */
    function syncRewriteUI() {
      const p = controls.rwProvider.value;
      $("sc-rw-anthropic").hidden = p !== "anthropic";
      $("sc-rw-openai").hidden = p !== "openai";
      $("sc-rw-tone-wrap").hidden = p === "";
      rewriteBtn.hidden = !rewriteReady();
    }

    /* rewriteReady reports whether the picked provider has what it needs to be called. */
    function rewriteReady() {
      switch (controls.rwProvider.value) {
        case "anthropic":
          return controls.rwKey.value.trim() !== "";
        case "openai":
          return controls.rwURL.value.trim() !== "" && controls.rwOModel.value.trim() !== "";
        default:
          return false;
      }
    }

    /* readSSE consumes a text/event-stream body, handing each data payload to onData
       until the stream ends. Payloads split across network chunks are reassembled. */
    async function readSSE(res, onData) {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true }).replaceAll("\r\n", "\n");
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          for (const line of chunk.split("\n")) {
            if (line.startsWith("data:")) onData(line.slice(5).trim());
          }
        }
      }
    }

    /* rewriteAnthropic sends the text to the Anthropic Messages API straight from the
       browser. The dangerous-direct-browser-access header opts into CORS; the key is
       the user's own and goes nowhere but Anthropic. With onDelta the reply streams,
       and onDelta gets the text accumulated so far after each chunk. */
    async function rewriteAnthropic(text, system, onDelta) {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": controls.rwKey.value.trim(),
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: JSON.stringify({
          model: controls.rwModel.value.trim() || "claude-opus-4-8",
          max_tokens: 16000,
          stream: Boolean(onDelta),
          system,
          messages: [{ role: "user", content: text }],
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error && data.error.message ? data.error.message : "HTTP " + res.status);
      }
      let out = "";
      let stop = "";
      if (onDelta) {
        await readSSE(res, (data) => {
          let ev;
          try {
            ev = JSON.parse(data);
          } catch {
            return;
          }
          if (ev.type === "error") {
            throw new Error(ev.error && ev.error.message ? ev.error.message : "stream error");
          }
          if (ev.type === "content_block_delta" && ev.delta && ev.delta.type === "text_delta") {
            out += ev.delta.text;
            onDelta(out);
          }
          if (ev.type === "message_delta" && ev.delta && ev.delta.stop_reason) {
            stop = ev.delta.stop_reason;
          }
        });
        // A stop_reason marks a finished generation. Its absence means the stream was cut
        // mid-reply, so the text is partial and must not be handed back as a finished rewrite.
        if (!stop) throw new Error("the reply stream ended early and may be truncated");
      } else {
        const data = await res.json().catch(() => ({}));
        stop = data.stop_reason;
        out = (data.content || [])
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("");
      }
      if (stop === "max_tokens") throw new Error("reply hit the token cap and is truncated");
      if (stop === "refusal") throw new Error("the model declined to rewrite the text");
      if (!out) throw new Error("reply had no text content");
      return out.trim();
    }

    /* rewriteOpenAI sends the text to any OpenAI-compatible chat completions endpoint,
       which covers Ollama, LM Studio, vLLM, and most gateways. Streams like
       rewriteAnthropic when onDelta is given. */
    async function rewriteOpenAI(text, system, onDelta) {
      const url = controls.rwURL.value.trim().replace(/\/+$/, "") + "/v1/chat/completions";
      const headers = { "content-type": "application/json" };
      const key = controls.rwOKey.value.trim();
      if (key) headers.authorization = "Bearer " + key;
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: controls.rwOModel.value.trim(),
          stream: Boolean(onDelta),
          messages: [
            { role: "system", content: system },
            { role: "user", content: text },
          ],
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error && data.error.message ? data.error.message : "HTTP " + res.status);
      }
      let out = "";
      if (onDelta) {
        let finish = "";
        let done = false;
        await readSSE(res, (data) => {
          if (data === "[DONE]") {
            done = true;
            return;
          }
          let ev;
          try {
            ev = JSON.parse(data);
          } catch {
            return;
          }
          const choice = ev.choices && ev.choices[0];
          if (!choice) return;
          if (choice.delta && choice.delta.content) {
            out += choice.delta.content;
            onDelta(out);
          }
          if (choice.finish_reason) {
            finish = choice.finish_reason;
            done = true;
          }
        });
        if (finish === "length") throw new Error("reply hit the token cap and is truncated");
        if (finish === "content_filter") throw new Error("the endpoint filtered the reply");
        // No [DONE] and no finish_reason means the stream was cut mid-reply, so the text is
        // partial. Treating it as complete would hand back a silently truncated rewrite.
        if (!done) throw new Error("the reply stream ended early and may be truncated");
      } else {
        const data = await res.json().catch(() => ({}));
        const choice = data.choices && data.choices[0];
        out = (choice && choice.message && choice.message.content) || "";
        if (choice && choice.finish_reason === "length") {
          throw new Error("reply hit the token cap and is truncated");
        }
        if (choice && choice.finish_reason === "content_filter") {
          throw new Error("the endpoint filtered the reply");
        }
      }
      if (!out) throw new Error("reply had no text content");
      return out.trim();
    }

    /* jsonObject cuts the first-to-last-brace span out of a model reply, tolerating
       code fences or stray prose around the verdict, like the CLI judge does. */
    function jsonObject(text) {
      const start = text.indexOf("{");
      const end = text.lastIndexOf("}");
      return start >= 0 && end > start ? text.slice(start, end + 1) : "";
    }

    /* verifyRewrite asks the same model whether the rewrite kept the meaning and turns
       the verdict into a status line. A broken check never takes the rewrite away. */
    async function verifyRewrite(original, rewritten, send) {
      setStatus("Checking the rewrite kept your meaning...");
      const judge = JSON.parse(await callEngine("slopJudgePrompt", ""));
      const user = "ORIGINAL:\n" + original + "\n\nREWRITE:\n" + rewritten;
      try {
        const reply = await send(user, judge.system);
        const verdict = JSON.parse(jsonObject(reply));
        if (verdict.faithful) {
          setStatus("Rewritten. Meaning check passed.");
          return;
        }
        const notes = (verdict.issues || [])
          .slice(0, 3)
          .map((i) => i.note || i.kind)
          .join("; ");
        setStatus("Rewritten, but the meaning check flagged: " + (notes || "unspecified changes"), true);
      } catch (err) {
        setStatus("Rewritten. Meaning check did not run: " + err.message, true);
      }
    }

    /* rewrite sends the chopped text through the configured model, mirroring the CLI:
       rules first, then the model pass on the rules output, then the optional check.
       The reply streams into the output pane as it arrives; the finished text gets the
       usual diff marks, and a failed stream rolls the pane back to the rules output. */
    async function rewrite() {
      const text = output.value.trim();
      if (!text || !rewriteReady() || !defaults) return;
      const promptRes = JSON.parse(await callEngine("slopRewritePrompt", JSON.stringify(buildProfile())));
      if (promptRes.error) {
        setStatus(promptRes.error, true);
        return;
      }
      rewriteBtn.disabled = true;
      const old = rewriteBtn.textContent;
      rewriteBtn.textContent = "Rewriting...";
      setStatus("");
      try {
        const send = controls.rwProvider.value === "anthropic" ? rewriteAnthropic : rewriteOpenAI;
        const rewritten = await send(text, promptRes.system, (partial) => {
          output.value = partial;
          outMarks.textContent = partial;
          output.scrollTop = output.scrollHeight;
        });
        output.value = rewritten;
        renderOutMarks(input.value, rewritten);
        ruleOutput = text;
        restoreBtn.hidden = false;
        if (controls.rwVerify.checked) {
          await verifyRewrite(text, rewritten, send);
        } else {
          setStatus("Rewritten. The panes now differ: left is your input, right is the model's rewrite.");
        }
      } catch (err) {
        output.value = text;
        renderOutMarks(input.value, text);
        setStatus("Rewrite failed: " + err.message, true);
      } finally {
        rewriteBtn.disabled = false;
        rewriteBtn.textContent = old;
      }
    }

    function setStatus(text, isError) {
      status.textContent = text || "";
      status.classList.toggle("sc-error", Boolean(isError));
      status.hidden = !text;
    }

    /* bandClass turns the engine's band into the chip's color class. The band comes from
       the engine rather than from thresholds kept here, so the page and every other surface
       draw the lines in one place. A result without a band, from an older cached engine,
       renders uncolored rather than guessed. */
    function bandClass(band) {
      return band ? "sc-score-" + band : "";
    }

    const scorePop = $("sc-score-pop");

    /* moved words how the score changed, so a chop that left the number alone never claims
       it came down. What a chop leaves behind is the author's call, and the number says so. */
    function moved(before, after, left) {
      if (after < before) return "down from " + before;
      if (after > before) return "up from " + before;
      return left ? "unchanged: what is left needs your judgment" : "unchanged";
    }

    /* renderScore paints the chip and refreshes the breakdown behind it. The engine
       hands over the raw ingredients, so the popover shows its work. */
    function renderScore(res) {
      const s = res.score;
      score.textContent = "slop " + s.value;
      score.className = "sc-score " + bandClass(res.band);
      score.hidden = false;
      $("sc-pop-value").textContent = s.value;
      $("sc-pop-tells").textContent = String(s.tells);
      $("sc-pop-words").textContent = String(s.words);
      $("sc-pop-density").textContent =
        s.density > 0
          ? "adds " + s.density + " for " + s.tellsPer100 + " tells per 100 words"
          : s.tellsPer100 + " tells per 100 words, adding nothing";
      /* Density is a rate, so a page dilutes the same evidence a sentence carries. The
         evidence component is what the rate misses, and showing it explains why the two do
         not score the same. A long text is scored in parts, and this is their average. */
      $("sc-pop-evidence").textContent =
        s.evidence > 0
          ? "adds " + s.evidence + (s.worst ? " for tells piled up, averaged over the parts" : " for tells piled up")
          : "nothing piled up";
      /* Whether a rhythm counts as flat is the engine's call, and it reports that by
         charging points for it. Reading s.cadence instead of comparing the cv against a
         number here keeps one threshold in the project rather than two that drift. */
      $("sc-pop-cadence").textContent =
        s.cadenceCv < 0
          ? "too short to judge"
          : s.cadence > 0
            ? "flat (cv " + s.cadenceCv + "), adding " + s.cadence + " to the score"
            : "varied (cv " + s.cadenceCv + ")";
      renderHabits(s);
      renderWorst(res);
      // The after-chop score sits beside the before score, so the improvement is visible.
      const after = res.scoreAfter;
      if (after) {
        scoreAfter.textContent = "→ " + after.value;
        scoreAfter.className = "sc-score sc-score-after " + bandClass(res.bandAfter);
        const verdict = moved(s.value, after.value, splitFindings(res.findings, res.remaining).left);
        scoreAfter.title = "Slop score after the chop: " + after.value + " of 100, " + verdict + ".";
        scoreAfter.hidden = false;
      } else {
        scoreAfter.hidden = true;
      }
    }

    /* worstPart is the span of the worst part of the input when the text is clean but for that
       part, or null. Both bands come from the engine. */
    let worstPart = null;

    /* renderWorst names the one bad part of a clean text, which the average hides. */
    function renderWorst(res) {
      const w = res.score.worst;
      worstPart = w && res.band === "low" && w.band === "high" ? w : null;
      $("sc-pop-part").hidden = !worstPart;
      $("sc-pop-part-text").textContent = worstPart ? "One part scores " + worstPart.value + "." : "";
      score.title = worstPart
        ? "Mostly clean. One part scores " + worstPart.value + ". Click for the breakdown."
        : "Click for the breakdown.";
    }

    /* showWorst selects the worst part in the input and scrolls to it. A textarea does not
       scroll to a selection, so the place is read off the mirror behind it, which wraps the
       same text at the same column. */
    function showWorst() {
      if (!worstPart) return;
      const { offset, length } = worstPart;
      setScorePop(false);
      input.focus({ preventScroll: true });
      input.setSelectionRange(offset, offset + length);
      const walk = document.createTreeWalker(marks, NodeFilter.SHOW_TEXT);
      let left = offset;
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        if (left < node.length) {
          const range = document.createRange();
          range.setStart(node, left);
          range.setEnd(node, left + 1);
          const top = range.getBoundingClientRect().top - marks.getBoundingClientRect().top;
          input.scrollTop = Math.max(0, marks.scrollTop + top - input.clientHeight / 4);
          return;
        }
        left -= node.length;
      }
    }

    /* HABITS are the register parts of the score: habits scored by their rate rather than
       tells counted one by one. Each shows as its own row only when it added points, and the
       rest share one line, so a clean text keeps a short breakdown. */
    const HABITS = [
      ["Hedging", "hedging", "hedge words like may and perhaps"],
      ["Weighing", "weighing", "on-the-one-hand balancing that never lands"],
      ["Drumbeat", "drumbeat", "short sentences landing on a bare \"that's\""],
      ["Tails", "tails", "sentences closing on an -ing clause"],
      ["Clauses", "clauses", "a comma in nearly every sentence"],
    ];

    /* renderHabits fills the habit rows and the total line. Every part the engine adds into
       the score has a row here, so the rows explain the whole number. Parts are rounded one
       by one, and the score caps at 100, so the total line appears only when the rows do not
       add up to the score on their own, and says why. */
    function renderHabits(s) {
      const quietRow = $("sc-pop-quiet-row");
      quietRow.parentNode.querySelectorAll(".sc-pop-habit").forEach((el) => el.remove());
      const quiet = [];
      let sum = (s.density || 0) + (s.evidence || 0) + (s.cadence || 0);
      for (const [label, key, what] of HABITS) {
        const pts = s[key] || 0;
        sum += pts;
        if (pts <= 0) {
          quiet.push(label.toLowerCase());
          continue;
        }
        const row = document.createElement("div");
        row.className = "sc-pop-habit";
        const dt = document.createElement("dt");
        dt.textContent = label;
        const dd = document.createElement("dd");
        dd.textContent = "adds " + pts + " for " + what;
        row.append(dt, dd);
        quietRow.before(row);
      }
      quietRow.hidden = quiet.length === 0;
      $("sc-pop-quiet").textContent = "nothing from " + listWords(quiet);
      const totalRow = $("sc-pop-total-row");
      totalRow.hidden = sum === s.value;
      $("sc-pop-total").textContent =
        sum > s.value && s.value === 100
          ? "the parts add to " + sum + ", capped at 100"
          : "the parts add to " + sum + ", rounded one by one";
    }

    /* listWords joins words as prose: "a", "a or b", "a, b, or c". */
    function listWords(words) {
      if (words.length < 3) return words.join(" or ");
      return words.slice(0, -1).join(", ") + ", or " + words[words.length - 1];
    }

    function setScorePop(open) {
      scorePop.hidden = !open;
      score.setAttribute("aria-expanded", String(open));
    }

    const MAX_ROWS = 400;

    /* Long matches and rule names are cut for the list so every finding stays one tidy
       pair of rows on a phone. The full text rides along in the title attribute. */
    function clip(s, n) {
      return s.length > n ? s.slice(0, n - 1) + "…" : s;
    }

    /* whyFor says in plain words why a finding fired, so a change is never a mystery.
       The class carries the reason and the replacement carries the action. */
    function whyFor(f) {
      const cls = f.rule.includes(":") ? f.rule.split(":", 1)[0] : f.rule;
      const reason =
        {
          word: "An overused word that has stopped saying much.",
          phrase: "A stock phrase. Readers have seen it so often that they skim past it.",
          char: "A character that gets tidied. Only em-dashes and invisible characters count toward the score.",
          structural: "A stock sentence pattern. It sounds polished but adds little.",
          replace: "Overused in stock writing. A plainer word does the job.",
          drop: "Filler. The sentence says the same thing without it.",
          case: "Your voice fixes how this word is capitalized.",
          regex: "One of your own regex rules.",
          spelling: "The dialect setting enforces this spelling.",
          length: "This sentence is longer than the limit you set. It doesn't count toward the score.",
          voice: "A step in the passive voice. Procedures read best as an instruction: say who does what.",
        }[cls] || "Tidying only. It doesn't count toward the score.";
      const action =
        f.replacement === undefined || f.replacement === null
          ? "There's no automatic fix, so the rewording is yours."
          : f.replacement === ""
            ? "The fix removes it."
            : "The fix swaps it.";
      return reason + " " + action;
    }

    /* keepMatch adds a finding's text to the Your voice keep list, so it is never flagged
       or swapped again, then re-chops so the row visibly disappears. */
    function keepMatch(text) {
      const entry = text.trim();
      if (!entry) return;
      const have = parseLines(controls.voiceKeep.value);
      if (!have.some((k) => k.toLowerCase() === entry.toLowerCase())) {
        controls.voiceKeep.value = (controls.voiceKeep.value.trim() + "\n" + entry).trim();
      }
      saveSettings();
      chop();
    }

    /* splitFindings says how many tells the chop rewrote and how many it left for the
       author. A finding with a replacement was rewritten. What is left is what a check
       reports on the cleaned text, so the number matches what the next run would find. A
       cached engine that predates the field falls back to the flag-only findings. */
    function splitFindings(findings, remaining) {
      const rewritten = (f) => f.replacement !== undefined && f.replacement !== null;
      const fixed = findings.filter(rewritten).length;
      const left = Array.isArray(remaining) ? remaining.length : findings.length - fixed;
      return { fixed, left };
    }

    function renderFindings(findings, remaining) {
      findingsList.textContent = "";
      if (!findings.length) {
        findingsBox.hidden = true;
        findingsSplit.textContent = "";
        return;
      }
      const word = findings.length === 1 ? "tell" : "tells";
      findingsCount.textContent = findings.length + " " + word;
      const { fixed, left } = splitFindings(findings, remaining);
      findingsSplit.textContent =
        ": " + fixed + " fixed, " + (left ? left + " left for you" : "none left");
      for (const f of findings.slice(0, MAX_ROWS)) {
        const li = document.createElement("li");
        const pos = document.createElement("code");
        pos.className = "sc-pos";
        pos.textContent = f.line + ":" + f.col;
        const rule = document.createElement("span");
        rule.className = "sc-rule";
        rule.textContent = clip(f.rule, 44);
        rule.title = f.rule;
        const match = document.createElement("code");
        match.className = "sc-match";
        match.textContent = clip(f.match, 36);
        match.title = f.match;
        /* Where and what it is on one row, the change itself on another, so a narrow
           screen never strands the arrow or the replacement on a line of their own. */
        const head = document.createElement("span");
        head.className = "sc-find-head";
        head.append(pos, rule);
        const change = document.createElement("span");
        change.className = "sc-find-change";
        change.append(match);
        if (f.replacement !== undefined && f.replacement !== null) {
          const arrow = document.createElement("span");
          arrow.className = "sc-arrow";
          arrow.textContent = "→";
          const repl = document.createElement("code");
          repl.className = "sc-repl";
          repl.textContent = f.replacement === "" ? "(removed)" : clip(f.replacement, 36);
          repl.title = f.replacement;
          change.append(arrow, repl);
        } else {
          const flag = document.createElement("span");
          flag.className = "sc-flag";
          flag.textContent = "flagged";
          change.append(flag);
        }
        li.append(head, change);
        /* Tapping a finding opens why it fired and a Keep button, so every change is
           explainable and every false positive is one tap from never firing again. */
        const why = document.createElement("span");
        why.className = "sc-find-why";
        why.textContent = whyFor(f);
        const keep = document.createElement("button");
        keep.type = "button";
        keep.className = "sc-keep";
        keep.textContent = "Keep this";
        keep.title = "Add " + JSON.stringify(f.match) + " to your voice's keep list.";
        keep.addEventListener("click", (e) => {
          e.stopPropagation();
          keepMatch(f.match);
        });
        const detail = document.createElement("span");
        detail.className = "sc-find-detail";
        detail.append(why, keep);
        li.append(detail);
        li.tabIndex = 0;
        li.addEventListener("click", () => li.classList.toggle("open"));
        li.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            li.classList.toggle("open");
          }
        });
        findingsList.appendChild(li);
      }
      if (findings.length > MAX_ROWS) {
        const li = document.createElement("li");
        li.className = "sc-more";
        li.textContent = "and " + (findings.length - MAX_ROWS) + " more";
        findingsList.appendChild(li);
      }
      findingsBox.hidden = false;
    }

    /* MAX_MARK_BYTES stops the highlight mirror from doubling very large pastes. */
    const MAX_MARK_BYTES = 200000;

    /* renderMarks paints the finding highlights behind the input text. Finding offsets
       are byte offsets from the engine, so segments are cut on the encoded text. */
    function renderMarks(text, findings) {
      // Pull the mirror in by the scrollbar width, if the platform draws one, so both
      // layers wrap at the same column. The two comes from the textarea borders.
      marks.style.right = Math.max(0, input.offsetWidth - input.clientWidth - 2) + "px";
      marks.textContent = "";
      const enc = new TextEncoder();
      const bytes = enc.encode(text);
      if (!findings.length || bytes.length > MAX_MARK_BYTES) {
        marks.textContent = text;
        return;
      }
      const dec = new TextDecoder();
      let prev = 0;
      for (const f of findings) {
        const end = f.offset + enc.encode(f.match).length;
        if (f.offset < prev || end > bytes.length) continue;
        if (f.offset > prev) {
          marks.appendChild(document.createTextNode(dec.decode(bytes.subarray(prev, f.offset))));
        }
        const m = document.createElement("mark");
        m.textContent = f.match;
        marks.appendChild(m);
        prev = end;
      }
      marks.appendChild(document.createTextNode(dec.decode(bytes.subarray(prev))));
      // The input scrolled to the end of a paste while the mirror was still short.
      marks.scrollTop = input.scrollTop;
    }

    /* renderOutMarks paints what changed behind the output text, diffing token by
       token against the input. Texts too far apart fall back to a plain mirror. */
    function renderOutMarks(from, to) {
      outMarks.style.right = Math.max(0, output.offsetWidth - output.clientWidth - 2) + "px";
      outMarks.textContent = "";
      if (!to || to.length > MAX_MARK_BYTES) {
        outMarks.textContent = to;
        return;
      }
      const ops = diffOps(tokens(from), tokens(to));
      if (!ops) {
        outMarks.textContent = to;
        return;
      }
      for (const [op, token] of ops) {
        if (op < 0) continue;
        if (op === 0 || /^\s+$/.test(token)) {
          outMarks.appendChild(document.createTextNode(token));
        } else {
          const m = document.createElement("mark");
          m.textContent = token;
          outMarks.appendChild(m);
        }
      }
    }

    /* chop runs the engine over the current input and paints the result. It runs in
       the worker, so only the newest call paints and slow chops show a status line
       instead of freezing the page. */
    let chopTicket = 0;
    async function chop() {
      if (!defaults) return;
      const text = input.value;
      if (!text.trim()) {
        output.value = "";
        marks.textContent = "";
        outMarks.textContent = "";
        score.hidden = true;
        scoreAfter.hidden = true;
        setScorePop(false);
        findingsBox.hidden = true;
        ruleOutput = null;
        restoreBtn.hidden = true;
        setStatus("");
        return;
      }
      const req = { text, profile: buildProfile(), presets: selectedPresets() };
      const ticket = ++chopTicket;
      const slow = setTimeout(() => setStatus("Chopping..."), 300);
      let res;
      try {
        res = JSON.parse(await callEngine("slopChop", JSON.stringify(req)));
      } catch (err) {
        clearTimeout(slow);
        if (ticket === chopTicket) setStatus("Engine error: " + err.message, true);
        return;
      }
      clearTimeout(slow);
      if (ticket !== chopTicket) return;
      if (res.error) {
        setStatus(res.error, true);
        return;
      }
      setStatus("");
      output.value = res.output;
      // A fresh chop replaces whatever a model rewrite left, so the stash dies.
      ruleOutput = null;
      restoreBtn.hidden = true;
      renderMarks(text, res.findings);
      renderOutMarks(text, res.output);
      renderScore(res);
      renderFindings(res.findings, res.remaining);
    }

    let timer = 0;
    function chopSoon() {
      clearTimeout(timer);
      timer = setTimeout(chop, 120);
    }

    function chopNow() {
      saveSettings();
      chop();
    }

    /* flash swaps a button label briefly to confirm a click. */
    function flash(btn, label) {
      const old = btn.textContent;
      btn.textContent = label;
      setTimeout(() => {
        btn.textContent = old;
      }, 1200);
    }

    async function toClipboard(text) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    }

    /* MAX_FILE_BYTES caps a dropped file at what the panes hold comfortably. */
    const MAX_FILE_BYTES = 2 * 1024 * 1024;

    /* droppedName remembers the last loaded file, so Download saves the chopped text
       under the same name and the result drops back in place of the original. */
    let droppedName = "";

    /* loadFile reads a dropped file into the input pane and chops it. */
    async function loadFile(file) {
      if (!file) return;
      if (file.size > MAX_FILE_BYTES) {
        const mb = (file.size / 1048576).toFixed(1);
        setStatus(file.name + " is " + mb + " MB. The pane takes up to 2 MB.", true);
        return;
      }
      let text;
      try {
        text = await file.text();
      } catch (err) {
        setStatus("Could not read " + file.name + ": " + err.message, true);
        return;
      }
      if (text.includes("\u0000")) {
        setStatus(file.name + " looks like binary, not text.", true);
        return;
      }
      droppedName = file.name;
      clearTimeout(timer);
      input.value = text;
      await chop();
      setStatus("Loaded " + file.name + ". Download saves the chopped copy.");
    }

    function renderPresets() {
      const box = $("sc-presets");
      box.textContent = "";
      for (const name of presetNames) {
        const label = document.createElement("label");
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.className = "sc-preset";
        cb.value = name;
        label.append(cb, " " + name);
        box.appendChild(label);
      }
    }

    function setDrawer(open) {
      drawer.hidden = !open;
      burger.setAttribute("aria-expanded", String(open));
    }

    /* Wire the static controls. The engine may still be loading; chop is a no-op
       until it lands, and the load path re-chops once ready. */
    input.addEventListener("input", chopSoon);
    input.addEventListener("scroll", () => {
      marks.scrollTop = input.scrollTop;
      marks.scrollLeft = input.scrollLeft;
    });
    output.addEventListener("scroll", () => {
      outMarks.scrollTop = output.scrollTop;
      outMarks.scrollLeft = output.scrollLeft;
    });
    clearBtn.addEventListener("click", () => {
      input.value = "";
      droppedName = "";
      chop();
      input.focus();
    });
    copyBtn.addEventListener("click", async () => {
      if (await toClipboard(output.value)) flash(copyBtn, "Copied");
    });
    shareTextBtn.addEventListener("click", async () => {
      if (!input.value) return;
      if (input.value.length > MAX_SHARE_TEXT) {
        flash(shareTextBtn, "Too long");
        return;
      }
      const url = new URL(document.baseURI);
      url.hash = "t=" + encodeShare({ t: input.value });
      if (await toClipboard(url.href)) flash(shareTextBtn, "Copied");
    });
    downloadBtn.addEventListener("click", () => {
      if (!output.value) return;
      const blob = new Blob([output.value], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = droppedName || "chopped.txt";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      flash(downloadBtn, "Saved");
    });

    /* File drop: the input pane takes a text file. Dragged text is not intercepted,
       so selection drops still land the way the textarea handles them natively. */
    const editor = input.closest(".sc-editor");
    let dragDepth = 0;
    editor.addEventListener("dragenter", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth++;
      editor.classList.add("sc-dropping");
    });
    editor.addEventListener("dragover", (e) => {
      if (hasFiles(e)) e.preventDefault();
    });
    editor.addEventListener("dragleave", () => {
      if (dragDepth > 0 && --dragDepth === 0) editor.classList.remove("sc-dropping");
    });
    editor.addEventListener("drop", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      editor.classList.remove("sc-dropping");
      loadFile(e.dataTransfer.files[0]);
    });
    rewriteBtn.addEventListener("click", rewrite);
    restoreBtn.addEventListener("click", () => {
      if (ruleOutput === null) return;
      output.value = ruleOutput;
      renderOutMarks(input.value, ruleOutput);
      restoreBtn.hidden = true;
      ruleOutput = null;
      setStatus("Rules output restored.");
    });
    score.addEventListener("click", () => setScorePop(scorePop.hidden));
    $("sc-pop-part-show").addEventListener("click", showWorst);
    document.addEventListener("click", (e) => {
      if (!scorePop.hidden && !scorePop.contains(e.target) && e.target !== score) {
        setScorePop(false);
      }
    });
    burger.addEventListener("click", () => setDrawer(drawer.hidden));
    closeBtn.addEventListener("click", () => setDrawer(false));
    root.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!drawer.hidden) setDrawer(false);
        if (!scorePop.hidden) setScorePop(false);
      }
    });
    drawer.addEventListener("change", () => {
      syncRewriteUI();
      chopNow();
    });
    drawer.addEventListener("input", (e) => {
      if (e.target.tagName === "TEXTAREA" || e.target.tagName === "INPUT") {
        saveSettings();
        syncRewriteUI();
        chopSoon();
      }
    });
    $("sc-export").addEventListener("click", async () => {
      const json = JSON.stringify(buildProfile(), null, 2);
      if (await toClipboard(json)) flash($("sc-export"), "Copied");
    });
    $("sc-share").addEventListener("click", async () => {
      // Keys never ride in a link. Everything else about the setup does.
      const state = settingsState();
      delete state.rwKey;
      delete state.rwOKey;
      const url = new URL(document.baseURI);
      url.hash = "s=" + encodeShare(state);
      if (await toClipboard(url.href)) flash($("sc-share"), "Copied");
    });
    $("sc-reset").addEventListener("click", () => {
      try {
        localStorage.removeItem(STORE_KEY);
      } catch {
        /* Nothing to clear. */
      }
      applySettings({});
      chop();
    });

    const sharedText = readShareText();
    if (sharedText !== null) input.value = sharedText;
    if (!input.value) input.value = SAMPLE;
    setStatus("Loading the chopper...");

    loadEngine()
      .then(() => {
        renderPresets();
        const shared = readShareHash();
        applySettings(shared || loadSettings() || {});
        if (shared) saveSettings();
        if (shared || sharedText !== null) {
          history.replaceState(null, "", location.pathname + location.search);
        }
        if (engineTag) engineTag.textContent = "engine " + engineVersion;
        setStatus("");
        chop().then(() => {
          if (shared) setStatus("Settings loaded from the shared link.");
          else if (sharedText !== null) setStatus("Text loaded from the shared link.");
        });
      })
      .catch((err) => {
        setStatus("Engine failed to load: " + err.message, true);
      });
  }

  function bootIfPresent() {
    const root = document.getElementById("sc-app");
    if (!root || root.dataset.booted) return;
    root.dataset.booted = "1";
    boot(root);
  }

  /* Material's instant navigation replaces the page body without a reload, so hook
     its document stream when present and fall back to the DOM event. */
  if (window.document$ && typeof window.document$.subscribe === "function") {
    window.document$.subscribe(bootIfPresent);
  } else {
    document.addEventListener("DOMContentLoaded", bootIfPresent);
    bootIfPresent();
  }
})();
