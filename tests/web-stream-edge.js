// Phase 10.8: standalone stream lifecycle checks. Run with node tests/web-stream-edge.js.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`STREAM EDGE FAIL ${name}: ${error}`);
  }));
}

function equal(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

async function rejection(promise, label) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error(`${label}: expected rejection`);
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test("writer abort waits for an in-flight sink write", async () => {
  const started = deferred();
  const finish = deferred();
  const reason = new Error("abort during write");
  const events = [];
  const stream = new WritableStream({
    async write(chunk) {
      events.push(chunk);
      started.resolve();
      await finish.promise;
      events.push("finished");
    },
    abort(error) {
      equal(error, reason, "sink abort reason");
      events.push("aborted");
    }
  });
  const writer = stream.getWriter();
  const closed = rejection(writer.closed, "writer.closed");
  const write = writer.write("started");
  await started.promise;
  const abort = writer.abort(reason);
  equal(events.join(","), "started", "abort deferred");
  finish.resolve();
  await Promise.all([write, abort]);
  equal(await closed, reason, "closed reason");
  equal(events.join(","), "started,finished,aborted", "sink order");
  writer.releaseLock();
  equal(stream.locked, false, "writer released");
});

test("controller signal carries the original abort reason", async () => {
  const reason = new Error("signal reason");
  let signal;
  let observed;
  const stream = new WritableStream({
    start(controller) {
      signal = controller.signal;
      signal.addEventListener("abort", () => { observed = signal.reason; });
    }
  });
  equal(signal.aborted, false, "initial signal");
  await stream.abort(reason);
  equal(signal.aborted, true, "aborted signal");
  equal(signal.reason, reason, "signal reason");
  equal(observed, reason, "abort event reason");
});

test("tee closes both pending branch reads when the source closes", async () => {
  const pulled = deferred();
  let controller;
  const source = new ReadableStream({
    start(value) { controller = value; },
    pull() { pulled.resolve(); }
  }, { highWaterMark: 0 });
  const [left, right] = source.tee();
  const a = left.getReader();
  const b = right.getReader();
  const reads = Promise.all([a.read(), b.read()]);
  await pulled.promise;
  controller.close();
  const results = await reads;
  for (const result of results) {
    equal(result.done, true, "branch done");
    equal(result.value, undefined, "branch value");
  }
  await Promise.all([a.closed, b.closed]);
  a.releaseLock();
  b.releaseLock();
});

test("pipeTo cancels an idle source on immediate destination error", async () => {
  const reason = new Error("destination failed");
  let cancelled;
  const source = new ReadableStream({
    cancel(error) { cancelled = error; }
  });
  const destination = new WritableStream({
    start(controller) { controller.error(reason); }
  });
  equal(await rejection(source.pipeTo(destination), "pipeTo"), reason, "pipe reason");
  equal(cancelled, reason, "source cancellation reason");
  equal(source.locked, false, "source released");
  equal(destination.locked, false, "destination released");
});

test("releasing a reader rejects its pending read and permits reacquisition", async () => {
  let controller;
  const stream = new ReadableStream({
    start(value) { controller = value; }
  });
  const reader = stream.getReader();
  const read = rejection(reader.read(), "pending read");
  const closed = rejection(reader.closed, "reader.closed");
  reader.releaseLock();
  equal(stream.locked, false, "reader released");
  equal((await read) instanceof TypeError, true, "read rejection");
  equal((await closed) instanceof TypeError, true, "closed rejection");
  const next = stream.getReader();
  controller.enqueue("retained");
  controller.close();
  equal((await next.read()).value, "retained", "replacement reader value");
  equal((await next.read()).done, true, "replacement reader done");
  next.releaseLock();
});

test("chained pipes preserve split UTF-8 sequences", async () => {
  const source = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([65, 0xc3]));
      controller.enqueue(new Uint8Array([0xa9, 0xf0, 0x9f]));
      controller.enqueue(new Uint8Array([0x8c]));
      controller.enqueue(new Uint8Array([0x8d, 66]));
      controller.close();
    }
  });
  let output = "";
  await source.pipeThrough(new TransformStream())
    .pipeThrough(new TextDecoderStream())
    .pipeTo(new WritableStream({
      write(chunk) { output += chunk; }
    }));
  equal(output, "Aé🌍B", "decoded output");
});

test("transform errors cancel upstream and abort downstream", async () => {
  const reason = new Error("transform failed");
  let cancelled;
  let aborted;
  const source = new ReadableStream({
    start(controller) { controller.enqueue("input"); },
    cancel(error) { cancelled = error; }
  });
  const transform = new TransformStream({
    transform() { throw reason; }
  });
  const destination = new WritableStream({
    abort(error) { aborted = error; }
  });
  const upstream = rejection(source.pipeTo(transform.writable), "upstream");
  const downstream = rejection(transform.readable.pipeTo(destination), "downstream");
  equal(await upstream, reason, "upstream reason");
  equal(await downstream, reason, "downstream reason");
  equal(cancelled, reason, "source cancel reason");
  equal(aborted, reason, "destination abort reason");
});

const timeout = setTimeout(() => {
  throw new Error("STREAM EDGE FAIL timed out waiting for streams");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`stream edge done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("Stream edge checks failed");
});
