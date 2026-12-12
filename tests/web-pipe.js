// Phase 10.8: standalone stream piping compatibility checks. Run with node tests/web-pipe.js.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`PIPE FAIL ${name}: ${error}`);
  }));
}

function equal(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

async function rejects(promise, expected) {
  try {
    await promise;
  } catch (error) {
    equal(error, expected, "rejection reason");
    return;
  }
  throw new Error("expected rejection");
}

async function rejectsTypeError(promise) {
  try {
    await promise;
  } catch (error) {
    equal(error instanceof TypeError, true, "TypeError rejection");
    return;
  }
  throw new Error("expected TypeError rejection");
}

function readable(...chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    }
  });
}

test("pipeTo locks both streams and closes after ordered writes", async () => {
  const events = [];
  const source = readable("a", "b", "c");
  const dest = new WritableStream({
    write(chunk) { events.push(chunk); },
    close() { events.push("close"); }
  });
  const pipe = source.pipeTo(dest);
  equal(source.locked, true, "source locked");
  equal(dest.locked, true, "destination locked");
  equal(await pipe, undefined, "pipe result");
  equal(events.join(","), "a,b,c,close", "write and close order");
  equal(source.locked, false, "source released");
  equal(dest.locked, false, "destination released");
});

test("pipeTo rejects an already locked source or destination", async () => {
  const source = readable(1);
  const dest = new WritableStream();
  const reader = source.getReader();
  await rejectsTypeError(source.pipeTo(dest));
  equal(dest.locked, false, "destination remains free");
  reader.releaseLock();
  const writer = dest.getWriter();
  await rejectsTypeError(source.pipeTo(dest));
  equal(source.locked, false, "source remains free");
  writer.releaseLock();
  await source.pipeTo(dest);
});

test("empty source closes destination without writes", async () => {
  let writes = 0;
  let closes = 0;
  await readable().pipeTo(new WritableStream({
    write() { writes++; },
    close() { closes++; }
  }));
  equal(writes, 0, "writes");
  equal(closes, 1, "closes");
});

test("source error aborts destination with the same reason", async () => {
  const reason = new Error("source failure");
  let aborted;
  const source = new ReadableStream({
    start(controller) { controller.error(reason); }
  });
  const dest = new WritableStream({
    abort(error) { aborted = error; }
  });
  await rejects(source.pipeTo(dest), reason);
  equal(aborted, reason, "abort reason");
  equal(source.locked, false, "source released");
  equal(dest.locked, false, "destination released");
});

test("destination write error cancels source", async () => {
  const reason = new Error("write failure");
  let canceled;
  const source = new ReadableStream({
    start(controller) { controller.enqueue(1); },
    cancel(error) { canceled = error; }
  });
  const dest = new WritableStream({
    write() { throw reason; }
  });
  await rejects(source.pipeTo(dest), reason);
  equal(canceled, reason, "cancel reason");
  equal(source.locked, false, "source released");
  equal(dest.locked, false, "destination released");
});

test("preventClose leaves destination writable", async () => {
  const events = [];
  const dest = new WritableStream({
    write(chunk) { events.push(chunk); },
    close() { events.push("close"); }
  });
  await readable(1).pipeTo(dest, { preventClose: true });
  equal(events.join(","), "1", "destination still open");
  await readable(2).pipeTo(dest);
  equal(events.join(","), "1,2,close", "destination reused");
});

test("preventCancel preserves source after a write error", async () => {
  const reason = new Error("write failure");
  let canceled = false;
  const source = new ReadableStream({
    start(controller) { controller.enqueue(1); controller.enqueue(2); },
    cancel() { canceled = true; }
  });
  const dest = new WritableStream({ write() { throw reason; } });
  await rejects(source.pipeTo(dest, { preventCancel: true }), reason);
  equal(canceled, false, "source not canceled");
  const reader = source.getReader();
  equal((await reader.read()).value, 2, "remaining chunk");
  await reader.cancel();
  reader.releaseLock();
});

test("preventAbort preserves destination after a source error", async () => {
  const reason = new Error("source failure");
  let aborted = false;
  let value;
  const source = new ReadableStream({
    start(controller) { controller.error(reason); }
  });
  const dest = new WritableStream({
    abort() { aborted = true; },
    write(chunk) { value = chunk; }
  });
  await rejects(source.pipeTo(dest, { preventAbort: true }), reason);
  equal(aborted, false, "destination not aborted");
  await readable(42).pipeTo(dest);
  equal(value, 42, "destination reused");
});

for (const preAborted of [true, false]) {
  test(preAborted ? "pre-aborted signal" : "in-flight abort signal", async () => {
    const ac = new AbortController();
    const reason = new Error("stop");
    let canceled, aborted;
    let writes = 0;
    const source = new ReadableStream({
      start(controller) { controller.enqueue(1); },
      cancel(error) { canceled = error; }
    });
    const dest = new WritableStream({
      write() { writes++; ac.abort(reason); },
      abort(error) { aborted = error; }
    });
    if (preAborted) ac.abort(reason);
    await rejects(source.pipeTo(dest, { signal: ac.signal }), reason);
    equal(writes, preAborted ? 0 : 1, "write count");
    equal(canceled, reason, "cancel reason");
    equal(aborted, reason, "abort reason");
    equal(source.locked, false, "source released");
    equal(dest.locked, false, "destination released");
  });
}

test("pipeThrough transforms chunks and flushes before close", async () => {
  const transform = new TransformStream({
    transform(chunk, controller) { controller.enqueue(chunk * 2); },
    flush(controller) { controller.enqueue("end"); }
  });
  const output = readable(1, 2, 3).pipeThrough(transform);
  equal(output, transform.readable, "returned readable");
  const chunks = [];
  await output.pipeTo(new WritableStream({
    write(chunk) { chunks.push(chunk); }
  }));
  equal(chunks.join(","), "2,4,6,end", "transformed output");
});

test("Blob.stream pipes exact bytes to a writable", async () => {
  const bytes = [];
  const blob = new Blob(["Aé", new Uint8Array([0, 128, 255])]);
  await blob.stream().pipeTo(new WritableStream({
    write(chunk) {
      equal(chunk instanceof Uint8Array, true, "byte chunk");
      for (const byte of chunk) bytes.push(byte);
    }
  }));
  equal(bytes.join(","), "65,195,169,0,128,255", "blob bytes");
});

test("backpressure stops pulls while a write is pending", async () => {
  let pulls = 0;
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const writing = new Promise(resolve => { started = resolve; });
  const source = new ReadableStream({
    pull(controller) {
      controller.enqueue(++pulls);
      if (pulls === 2) controller.close();
    }
  }, { highWaterMark: 0 });
  const pipe = source.pipeTo(new WritableStream({
    write(chunk) {
      if (chunk === 1) { started(); return gate; }
    }
  }));
  await writing;
  await new Promise(resolve => setTimeout(resolve, 0));
  const blockedPulls = pulls;
  release();
  await pipe;
  equal(blockedPulls, 1, "pulls while blocked");
  equal(pulls, 2, "pulls after release");
});

const timeout = setTimeout(() => {
  throw new Error("PIPE FAIL timed out waiting for pipes");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`pipe done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("Stream piping compatibility checks failed");
});
