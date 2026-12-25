/* The engine host: the code that runs the Go engine and answers calls to it. It runs inside a
   Web Worker, so a check never blocks typing, and on the main thread when no worker can start.

   workerHost is turned into source text to build the worker, so it may only use its own
   arguments and the globals every worker has. self is the worker there and the window here. */
"use strict";

// decodePayload unpacks the inlined engine, base64 over gzip, into wasm bytes.
async function decodePayload(packed) {
  const compressed = Uint8Array.from(atob(packed), (c) => c.charCodeAt(0));
  const gunzip = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(gunzip).arrayBuffer());
}

// startEngine runs the Go engine in this thread and resolves with a call function that takes
// the name of an engine export and its request. runtime defines Go's glue on the global object.
async function startEngine(runtime, decode, packed) {
  runtime();
  const go = new self.Go();
  const { instance } = await WebAssembly.instantiate(await decode(packed), go.importObject);
  let exited = false;
  go.run(instance).then(
    () => (exited = true),
    () => (exited = true),
  );
  // The Go program registers its exports before it first yields, and this waits for that.
  await new Promise((r) => self.setTimeout(r, 0));
  if (exited || typeof self.slopCheck !== "function") throw new Error("the engine did not start");
  return (name, request) => {
    const answer = self[name](JSON.stringify(request));
    // A Go panic ends the program and the call returns nothing.
    if (typeof answer !== "string") throw new Error("the engine stopped");
    return JSON.parse(answer);
  };
}

// workerHost answers messages inside the worker. The first message carries the payload, and
// each later one is a call. A call that throws means the engine is gone, which the reply says.
function workerHost(runtime, decode, start) {
  let call = null;
  self.onmessage = async (event) => {
    const { id, packed, name, request } = event.data;
    try {
      if (packed) {
        call = await start(runtime, decode, packed);
        self.postMessage({ id });
      } else {
        self.postMessage({ id, answer: call(name, request) });
      }
    } catch (err) {
      self.postMessage({ id, failed: String((err && err.message) || err) });
    }
  };
}

// workerSource returns the text of a worker script holding the engine host.
function workerSource(runtime) {
  return `(${workerHost})(${runtime},${decodePayload},${startEngine});`;
}

module.exports = { decodePayload, startEngine, workerSource };
