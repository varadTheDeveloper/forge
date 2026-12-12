// Phase 10.8: standalone WritableStream compatibility checks. Run with node tests/web-writable-stream.js.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`WRITABLE STREAM FAIL ${name}: ${error}`);
  }));
}

function equal(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

function throwsTypeError(body, label) {
  try {
    body();
  } catch (error) {
    equal(error instanceof TypeError, true, label);
    return;
  }
  throw new Error(`${label}: expected TypeError`);
}

async function rejects(promise, expected, label) {
  try {
    await promise;
  } catch (error) {
    if (expected === TypeError) {
      equal(error instanceof TypeError, true, label);
    } else {
      equal(error, expected, label);
    }
    return;
  }
  throw new Error(`${label}: expected rejection`);
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test("default stream accepts writes and closes", async () => {
  const stream = new WritableStream();
  equal(stream.locked, false, "initial lock");
  const writer = stream.getWriter();
  equal(stream.locked, true, "writer lock");
  equal(writer.desiredSize, 1, "initial desired size");
  equal(await writer.ready, undefined, "initial ready");
  equal(await writer.write("hello"), undefined, "write result");
  equal(await writer.close(), undefined, "close result");
  equal(await writer.closed, undefined, "closed result");
  equal(writer.desiredSize, 0, "closed desired size");
});

test("writer holds an exclusive lock", async () => {
  const stream = new WritableStream();
  const writer = stream.getWriter();
  throwsTypeError(() => stream.getWriter(), "second writer");
  await rejects(stream.close(), TypeError, "locked close");
  await rejects(stream.abort("stop"), TypeError, "locked abort");
  equal(stream.locked, true, "lock retained");
  await writer.close();
  equal(stream.locked, true, "lock after close");
  writer.releaseLock();
  equal(stream.locked, false, "released lock");
});

test("sink receives chunks unchanged and in order", async () => {
  const chunks = [];
  const stream = new WritableStream({
    write(chunk) { chunks.push(chunk); }
  });
  const writer = stream.getWriter();
  const object = { value: 42 };
  await writer.write(object);
  await writer.write(undefined);
  await writer.write("last");
  await writer.close();
  equal(chunks.length, 3, "chunk count");
  equal(chunks[0], object, "object identity");
  equal(chunks[1], undefined, "undefined chunk");
  equal(chunks[2], "last", "last chunk");
});

test("stream close invokes the sink once", async () => {
  let closes = 0;
  const stream = new WritableStream({
    close() { closes++; }
  });
  equal(await stream.close(), undefined, "close result");
  equal(closes, 1, "close count");
  await rejects(stream.close(), TypeError, "second close");
  equal(await stream.abort("late"), undefined, "abort after close");
  const writer = stream.getWriter();
  await writer.closed;
  await rejects(writer.write("late"), TypeError, "write after close");
  equal(closes, 1, "final close count");
});

test("writer close waits for queued writes", async () => {
  const gate = deferred();
  const started = deferred();
  const events = [];
  const writer = new WritableStream({
    write(chunk) {
      events.push(chunk);
      started.resolve();
      return gate.promise;
    },
    close() { events.push("close"); }
  }).getWriter();
  const write = writer.write("write");
  const close = writer.close();
  await started.promise;
  equal(events.join(","), "write", "close pending");
  await rejects(writer.write("late"), TypeError, "write while closing");
  gate.resolve();
  await Promise.all([write, close, writer.closed]);
  equal(events.join(","), "write,close", "sink order");
  await rejects(writer.close(), TypeError, "second writer close");
});

test("writer abort forwards the reason and errors the stream", async () => {
  const reason = new Error("cancelled");
  let received;
  let aborts = 0;
  const writer = new WritableStream({
    abort(value) {
      received = value;
      aborts++;
    }
  }).getWriter();
  const closed = rejects(writer.closed, reason, "closed rejection");
  equal(await writer.abort(reason), undefined, "abort result");
  await closed;
  equal(received, reason, "abort reason");
  equal(aborts, 1, "abort count");
  equal(writer.desiredSize, null, "errored desired size");
  await rejects(writer.write("late"), reason, "write after abort");
  await writer.abort("again");
  equal(aborts, 1, "repeated abort count");
});

test("unlocked stream abort waits for the sink", async () => {
  const gate = deferred();
  const started = deferred();
  const reason = { stop: true };
  let settled = false;
  const stream = new WritableStream({
    abort(value) {
      equal(value, reason, "abort reason");
      started.resolve();
      return gate.promise;
    }
  });
  const abort = stream.abort(reason).then(() => { settled = true; });
  await started.promise;
  await Promise.resolve();
  equal(settled, false, "abort still pending");
  gate.resolve();
  await abort;
  equal(settled, true, "abort settled");
  await rejects(stream.getWriter().closed, reason, "aborted stream");
});

test("synchronous start errors escape construction", () => {
  const reason = new Error("start failed");
  try {
    new WritableStream({
      start() { throw reason; }
    });
  } catch (error) {
    equal(error, reason, "start error identity");
    return;
  }
  throw new Error("expected construction to throw");
});

test("rejected start prevents queued writes", async () => {
  const reason = new Error("start rejected");
  let writes = 0;
  const writer = new WritableStream({
    start() { return Promise.reject(reason); },
    write() { writes++; }
  }).getWriter();
  await Promise.all([
    rejects(writer.write("queued"), reason, "queued write"),
    rejects(writer.closed, reason, "closed rejection")
  ]);
  await rejects(writer.ready, reason, "ready rejection");
  equal(writes, 0, "sink write count");
  equal(writer.desiredSize, null, "errored desired size");
});

test("sink writes run serially", async () => {
  const gate = deferred();
  const started = deferred();
  const events = [];
  const writer = new WritableStream({
    async write(chunk) {
      events.push(`start${chunk}`);
      if (chunk === 1) {
        started.resolve();
        await gate.promise;
      }
      events.push(`end${chunk}`);
    }
  }).getWriter();
  const first = writer.write(1);
  const second = writer.write(2);
  await started.promise;
  await Promise.resolve();
  equal(events.join(","), "start1", "second write blocked");
  gate.resolve();
  await Promise.all([first, second]);
  equal(events.join(","), "start1,end1,start2,end2", "serial order");
  await writer.close();
});

test("ready tracks default backpressure", async () => {
  const gate = deferred();
  const writer = new WritableStream({
    write() { return gate.promise; }
  }).getWriter();
  const initial = writer.ready;
  await initial;
  const write = writer.write("chunk");
  equal(writer.desiredSize, 0, "full queue");
  const ready = writer.ready;
  equal(ready === initial, false, "new ready promise");
  let settled = false;
  ready.then(() => { settled = true; });
  await Promise.resolve();
  equal(settled, false, "ready pending");
  gate.resolve();
  await Promise.all([write, ready]);
  equal(settled, true, "ready fulfilled");
  equal(writer.desiredSize, 1, "restored capacity");
  await writer.close();
});

test("custom sizing accounts for queued and in-flight chunks", async () => {
  const gate = deferred();
  const writer = new WritableStream({
    write() { return gate.promise; }
  }, {
    highWaterMark: 4,
    size(chunk) { return chunk.length; }
  }).getWriter();
  equal(writer.desiredSize, 4, "initial capacity");
  const first = writer.write("abc");
  equal(writer.desiredSize, 1, "remaining capacity");
  const second = writer.write("de");
  equal(writer.desiredSize, -1, "overfull queue");
  const ready = writer.ready;
  gate.resolve();
  await Promise.all([first, second, ready]);
  equal(writer.desiredSize, 4, "drained capacity");
  await writer.close();
});

test("releaseLock invalidates the writer and permits reacquisition", async () => {
  const stream = new WritableStream();
  const writer = stream.getWriter();
  writer.releaseLock();
  writer.releaseLock();
  equal(stream.locked, false, "released lock");
  throwsTypeError(() => writer.desiredSize, "released desired size");
  await Promise.all([
    rejects(writer.ready, TypeError, "released ready"),
    rejects(writer.closed, TypeError, "released closed"),
    rejects(writer.write("x"), TypeError, "released write"),
    rejects(writer.close(), TypeError, "released close"),
    rejects(writer.abort(), TypeError, "released abort")
  ]);
  const next = stream.getWriter();
  await next.write("ok");
  await next.close();
});

test("sink write failure rejects queued writes and closed", async () => {
  const reason = new Error("write failed");
  let writes = 0;
  const writer = new WritableStream({
    write() {
      writes++;
      throw reason;
    }
  }).getWriter();
  await Promise.all([
    rejects(writer.write("first"), reason, "first write"),
    rejects(writer.write("second"), reason, "queued write"),
    rejects(writer.closed, reason, "closed rejection")
  ]);
  equal(writes, 1, "sink write count");
  equal(writer.desiredSize, null, "errored desired size");
  await rejects(writer.ready, reason, "ready rejection");
});

// Keep the event loop alive if a stream operation never settles.
const timeout = setTimeout(() => {
  throw new Error("WRITABLE STREAM FAIL timed out waiting for operations");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`writable stream done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("WritableStream compatibility checks failed");
});
