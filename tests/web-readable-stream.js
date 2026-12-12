// Phase 10.8: standalone ReadableStream compatibility checks.
// Run with node tests/web-readable-stream.js or Forge.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`READABLE STREAM FAIL ${name}: ${error}`);
  }));
}

function equal(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

function checkRead(result, value, done, label) {
  equal(result.done, done, `${label} done`);
  equal(result.value, value, `${label} value`);
}

function checkError(error, expected, label) {
  if (typeof expected === "function") {
    equal(error instanceof expected, true, `${label} error type`);
  } else {
    equal(error, expected, `${label} error identity`);
  }
}

function throws(body, expected, label) {
  try {
    body();
  } catch (error) {
    checkError(error, expected, label);
    return;
  }
  throw new Error(`${label}: expected an exception`);
}

async function rejects(promise, expected, label) {
  try {
    await promise;
  } catch (error) {
    checkError(error, expected, label);
    return;
  }
  throw new Error(`${label}: expected a rejection`);
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((fulfill, fail) => {
    resolve = fulfill;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function nextTurn() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

test("default construction creates an unlocked readable stream", async () => {
  const stream = new ReadableStream();
  equal(stream.locked, false, "initial lock");
  const reader = stream.getReader();
  equal(reader instanceof ReadableStreamDefaultReader, true, "reader type");
  equal(stream.locked, true, "reader lock");
  equal(await reader.cancel(), undefined, "cancel result");
  equal(await reader.closed, undefined, "closed result");
  checkRead(await reader.read(), undefined, true, "read after cancel");
  reader.releaseLock();
  equal(stream.locked, false, "released lock");
});

test("start runs synchronously with a default controller", async () => {
  let controller;
  let starts = 0;
  const source = {
    start(value) {
      starts++;
      equal(this, source, "start receiver");
      controller = value;
      equal(controller instanceof ReadableStreamDefaultController,
            true, "controller type");
      equal(controller.desiredSize, 1, "default desired size");
      controller.enqueue("ready");
      equal(controller.desiredSize, 0, "full queue");
      controller.close();
    }
  };
  const stream = new ReadableStream(source);
  equal(starts, 1, "synchronous start count");
  const reader = stream.getReader();
  checkRead(await reader.read(), "ready", false, "initial chunk");
  checkRead(await reader.read(), undefined, true, "end");
  equal(await reader.closed, undefined, "closed result");
  equal(controller.desiredSize, 0, "closed desired size");
});

test("default streams preserve chunk identity and FIFO order", async () => {
  const object = { id: 7 };
  const bytes = new Uint8Array([1, 2, 3]);
  const chunks = [object, bytes, undefined, null, false, 0, "", "last"];
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    }
  });
  const reader = stream.getReader();
  for (let i = 0; i < chunks.length; i++) {
    checkRead(await reader.read(), chunks[i], false, `chunk ${i}`);
  }
  checkRead(await reader.read(), undefined, true, "end");
  checkRead(await reader.read(), undefined, true, "repeated end");
  equal(await reader.closed, undefined, "closed result");
});

test("pending reads receive chunks in request order", async () => {
  let controller;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
    }
  });
  const reader = stream.getReader();
  const first = reader.read();
  const second = reader.read();
  const third = reader.read();
  controller.enqueue("first");
  controller.enqueue("second");
  controller.close();
  const results = await Promise.all([first, second, third]);
  checkRead(results[0], "first", false, "first read");
  checkRead(results[1], "second", false, "second read");
  checkRead(results[2], undefined, true, "third read");
  equal(await reader.closed, undefined, "closed result");
});

test("an empty stream keeps reads pending until enqueue", async () => {
  let controller;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
    }
  });
  const reader = stream.getReader();
  let settled = false;
  const read = reader.read().then(result => {
    settled = true;
    return result;
  });
  await nextTurn();
  equal(settled, false, "empty read settled");
  controller.enqueue("later");
  checkRead(await read, "later", false, "delayed chunk");
  controller.close();
  equal(await reader.closed, undefined, "closed result");
});

test("getReader and the default reader constructor enforce locking", async () => {
  const stream = new ReadableStream();
  const first = new ReadableStreamDefaultReader(stream);
  equal(stream.locked, true, "constructor lock");
  throws(() => stream.getReader(), TypeError, "second getReader");
  throws(() => new ReadableStreamDefaultReader(stream),
         TypeError, "second constructor");
  await rejects(stream.cancel("locked"), TypeError, "locked stream cancel");
  equal(stream.locked, true, "lock after rejected cancel");
  first.releaseLock();
  equal(stream.locked, false, "first release");
  const second = stream.getReader();
  equal(stream.locked, true, "second lock");
  await second.cancel();
  second.releaseLock();
  equal(stream.locked, false, "second release");
});

test("releaseLock preserves queued chunks for the next reader", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue("one");
      controller.enqueue("two");
      controller.close();
    }
  });
  const first = stream.getReader();
  checkRead(await first.read(), "one", false, "first reader");
  const closed = rejects(first.closed, TypeError, "released closed promise");
  equal(first.releaseLock(), undefined, "release result");
  equal(first.releaseLock(), undefined, "repeated release");
  await closed;
  equal(stream.locked, false, "released stream");
  await rejects(first.read(), TypeError, "released read");
  await rejects(first.cancel(), TypeError, "released cancel");
  const second = stream.getReader();
  checkRead(await second.read(), "two", false, "second reader");
  checkRead(await second.read(), undefined, true, "end");
  equal(await second.closed, undefined, "second reader closed");
});

test("releaseLock rejects pending reads without cancelling the source", async () => {
  let controller;
  let cancellations = 0;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
    },
    cancel() {
      cancellations++;
    }
  });
  const first = stream.getReader();
  const reads = [
    rejects(first.read(), TypeError, "first pending read"),
    rejects(first.read(), TypeError, "second pending read"),
    rejects(first.closed, TypeError, "pending closed promise")
  ];
  first.releaseLock();
  await Promise.all(reads);
  equal(stream.locked, false, "released lock");
  equal(cancellations, 0, "source cancellations");
  const second = stream.getReader();
  controller.enqueue("recovered");
  controller.close();
  checkRead(await second.read(), "recovered", false, "replacement reader");
  equal(await second.closed, undefined, "replacement reader closed");
});

test("releaseLock replaces the closed promise of a closed reader", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.close();
    }
  });
  const reader = stream.getReader();
  const closed = reader.closed;
  equal(await closed, undefined, "original closed promise");
  reader.releaseLock();
  equal(reader.closed === closed, false, "replacement closed promise");
  await rejects(reader.closed, TypeError, "released closed promise");
  equal(await closed, undefined, "original promise remains fulfilled");
  const replacement = stream.getReader();
  checkRead(await replacement.read(), undefined, true, "replacement read");
});

test("close drains the queue before fulfilling closed", async () => {
  let controller;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
      controller.enqueue("a");
      controller.enqueue("b");
      controller.close();
    }
  });
  const reader = stream.getReader();
  let closed = false;
  const completion = reader.closed.then(() => {
    closed = true;
  });
  await nextTurn();
  equal(closed, false, "closed before draining");
  checkRead(await reader.read(), "a", false, "first chunk");
  await nextTurn();
  equal(closed, false, "closed with one chunk left");
  checkRead(await reader.read(), "b", false, "last chunk");
  await completion;
  equal(closed, true, "closed after draining");
  equal(controller.desiredSize, 0, "closed desired size");
  checkRead(await reader.read(), undefined, true, "end");
});

test("close rejects further enqueue and close operations", async () => {
  let controller;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
      controller.enqueue("queued");
      controller.close();
    }
  });
  throws(() => controller.enqueue("late"), TypeError, "enqueue after close");
  throws(() => controller.close(), TypeError, "duplicate close");
  const reader = stream.getReader();
  checkRead(await reader.read(), "queued", false, "original chunk");
  equal(await reader.closed, undefined, "closed result");
  throws(() => controller.enqueue("late"), TypeError, "enqueue after drain");
  throws(() => controller.close(), TypeError, "close after drain");
  controller.error(new Error("ignored"));
  checkRead(await reader.read(), undefined, true, "closed stream");
});

test("close fulfills all pending reads and retains the reader lock", async () => {
  let controller;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
    }
  });
  const reader = stream.getReader();
  const first = reader.read();
  const second = reader.read();
  controller.close();
  checkRead(await first, undefined, true, "first pending read");
  checkRead(await second, undefined, true, "second pending read");
  equal(await reader.closed, undefined, "closed result");
  equal(stream.locked, true, "closed reader lock");
  reader.releaseLock();
  equal(stream.locked, false, "released closed reader");
});

test("stream cancellation discards queued chunks and passes the reason", async () => {
  const reason = { reason: "stop" };
  let received;
  let cancellations = 0;
  let controller;
  const source = {
    start(value) {
      controller = value;
      controller.enqueue("discard");
    },
    cancel(value) {
      equal(this, source, "cancel receiver");
      cancellations++;
      received = value;
      return "ignored";
    }
  };
  const stream = new ReadableStream(source);
  equal(await stream.cancel(reason), undefined, "cancel result");
  equal(received, reason, "cancel reason");
  equal(cancellations, 1, "cancel count");
  equal(controller.desiredSize, 0, "cancelled desired size");
  throws(() => controller.enqueue("late"), TypeError, "enqueue after cancel");
  equal(await stream.cancel("again"), undefined, "repeated cancel");
  equal(cancellations, 1, "repeated cancel count");
  const reader = stream.getReader();
  checkRead(await reader.read(), undefined, true, "discarded queue");
  equal(await reader.closed, undefined, "closed result");
});

test("reader cancellation fulfills pending reads and keeps the lock", async () => {
  let received;
  let cancellations = 0;
  const stream = new ReadableStream({
    cancel(reason) {
      cancellations++;
      received = reason;
    }
  });
  const reader = stream.getReader();
  const first = reader.read();
  const second = reader.read();
  equal(await reader.cancel("stop"), undefined, "reader cancel result");
  equal(received, "stop", "reader cancel reason");
  equal(cancellations, 1, "cancel count");
  checkRead(await first, undefined, true, "first pending read");
  checkRead(await second, undefined, true, "second pending read");
  equal(await reader.closed, undefined, "reader closed");
  equal(stream.locked, true, "cancelled reader lock");
  equal(await reader.cancel(), undefined, "repeated reader cancel");
  equal(cancellations, 1, "repeated cancel count");
  reader.releaseLock();
  equal(stream.locked, false, "released lock");
});

test("cancellation waits for asynchronous source cleanup", async () => {
  const cleanup = deferred();
  let settled = false;
  const stream = new ReadableStream({
    cancel() {
      return cleanup.promise;
    }
  });
  const reader = stream.getReader();
  const read = reader.read();
  const cancellation = reader.cancel().then(value => {
    settled = true;
    return value;
  });
  checkRead(await read, undefined, true, "read during cleanup");
  equal(await reader.closed, undefined, "closed during cleanup");
  await nextTurn();
  equal(settled, false, "cancel settled before cleanup");
  cleanup.resolve("ignored");
  equal(await cancellation, undefined, "cleanup result");
  equal(settled, true, "cancel settled after cleanup");
});

test("a rejected source cancellation leaves the stream closed", async () => {
  const failure = new Error("cleanup failed");
  const stream = new ReadableStream({
    cancel() {
      return Promise.reject(failure);
    }
  });
  const reader = stream.getReader();
  await rejects(reader.cancel(), failure, "cancel rejection");
  equal(await reader.closed, undefined, "closed after failed cleanup");
  checkRead(await reader.read(), undefined, true, "read after failed cleanup");
});

test("a throwing cancel callback rejects the cancellation promise", async () => {
  const failure = new Error("cancel failed");
  const stream = new ReadableStream({
    cancel() {
      throw failure;
    }
  });
  await rejects(stream.cancel(), failure, "throwing cancel");
  const reader = stream.getReader();
  equal(await reader.closed, undefined, "closed after cancel throw");
  checkRead(await reader.read(), undefined, true, "end");
});

test("cancelling a closed stream skips source cancellation", async () => {
  let cancellations = 0;
  const stream = new ReadableStream({
    start(controller) {
      controller.close();
    },
    cancel() {
      cancellations++;
    }
  });
  equal(await stream.cancel("late"), undefined, "closed cancel result");
  equal(cancellations, 0, "closed source cancel count");
});

test("controller error discards buffered chunks and preserves the reason", async () => {
  const failure = new Error("source failed");
  let controller;
  let cancellations = 0;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
      controller.enqueue("discard");
    },
    cancel() {
      cancellations++;
    }
  });
  const reader = stream.getReader();
  const closed = rejects(reader.closed, failure, "errored closed promise");
  controller.error(failure);
  controller.error(new Error("ignored"));
  await closed;
  equal(controller.desiredSize, null, "errored desired size");
  await rejects(reader.read(), failure, "errored read");
  await rejects(reader.read(), failure, "repeated errored read");
  await rejects(reader.cancel(), failure, "errored reader cancel");
  throws(() => controller.enqueue("late"), TypeError, "errored enqueue");
  throws(() => controller.close(), TypeError, "errored close");
  reader.releaseLock();
  await rejects(stream.cancel(), failure, "errored stream cancel");
  equal(cancellations, 0, "errored source cancel count");
});

test("controller error rejects all outstanding reads", async () => {
  const failure = { message: "failed" };
  let controller;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
    }
  });
  const reader = stream.getReader();
  const results = [
    rejects(reader.read(), failure, "first pending read"),
    rejects(reader.read(), failure, "second pending read"),
    rejects(reader.closed, failure, "pending closed promise")
  ];
  controller.error(failure);
  await Promise.all(results);
  equal(stream.locked, true, "errored reader lock");
  reader.releaseLock();
  const replacement = stream.getReader();
  await Promise.all([
    rejects(replacement.closed, failure, "replacement closed"),
    rejects(replacement.read(), failure, "replacement read")
  ]);
});

test("a synchronous start exception escapes construction", () => {
  const failure = new Error("start failed");
  throws(() => new ReadableStream({
    start() {
      throw failure;
    }
  }), failure, "throwing start");
});

test("asynchronous start delays pull until initialization completes", async () => {
  const initialization = deferred();
  let starts = 0;
  let pulls = 0;
  const stream = new ReadableStream({
    async start() {
      starts++;
      await initialization.promise;
    },
    pull(controller) {
      pulls++;
      controller.enqueue("ready");
      controller.close();
    }
  });
  const reader = stream.getReader();
  const read = reader.read();
  await nextTurn();
  equal(starts, 1, "start count");
  equal(pulls, 0, "pulls before initialization");
  initialization.resolve();
  checkRead(await read, "ready", false, "initialized read");
  equal(pulls, 1, "pulls after initialization");
  equal(await reader.closed, undefined, "closed result");
});

test("asynchronous start can enqueue and close without pulling", async () => {
  const initialization = deferred();
  let pulls = 0;
  const stream = new ReadableStream({
    async start(controller) {
      await initialization.promise;
      controller.enqueue("from start");
      controller.close();
    },
    pull() {
      pulls++;
    }
  });
  const reader = stream.getReader();
  const read = reader.read();
  initialization.resolve();
  checkRead(await read, "from start", false, "start chunk");
  checkRead(await reader.read(), undefined, true, "end");
  equal(await reader.closed, undefined, "closed result");
  equal(pulls, 0, "pull count");
});

test("a rejected start errors pending reads and prevents pull", async () => {
  const initialization = deferred();
  const failure = new Error("initialization failed");
  let pulls = 0;
  const stream = new ReadableStream({
    start() {
      return initialization.promise;
    },
    pull() {
      pulls++;
    }
  });
  const reader = stream.getReader();
  const results = [
    rejects(reader.read(), failure, "pending read"),
    rejects(reader.closed, failure, "closed promise")
  ];
  initialization.reject(failure);
  await Promise.all(results);
  await rejects(reader.read(), failure, "later read");
  equal(pulls, 0, "pull count");
});

test("a throwing pull errors the stream", async () => {
  const failure = new Error("pull failed");
  const stream = new ReadableStream({
    pull() {
      throw failure;
    }
  });
  const reader = stream.getReader();
  await Promise.all([
    rejects(reader.closed, failure, "closed promise"),
    rejects(reader.read(), failure, "throwing pull read")
  ]);
});

test("a rejected asynchronous pull errors the stream", async () => {
  const failure = new Error("async pull failed");
  const stream = new ReadableStream({
    async pull() {
      await Promise.resolve();
      throw failure;
    }
  });
  const reader = stream.getReader();
  await Promise.all([
    rejects(reader.closed, failure, "closed promise"),
    rejects(reader.read(), failure, "rejected pull read")
  ]);
});

test("default backpressure fills one slot and resumes after a read", async () => {
  let pulls = 0;
  let controller;
  const source = {
    start(value) {
      controller = value;
    },
    pull(value) {
      equal(this, source, "pull receiver");
      equal(value, controller, "pull controller");
      value.enqueue(++pulls);
    }
  };
  const stream = new ReadableStream(source);
  await nextTurn();
  equal(pulls, 1, "initial pull count");
  equal(controller.desiredSize, 0, "initial full queue");
  const reader = stream.getReader();
  checkRead(await reader.read(), 1, false, "first chunk");
  await nextTurn();
  equal(pulls, 2, "refill pull count");
  equal(controller.desiredSize, 0, "refilled queue");
  await nextTurn();
  equal(pulls, 2, "pull count while full");
  await reader.cancel();
});

test("zero high water mark pulls only for pending reads", async () => {
  let pulls = 0;
  const stream = new ReadableStream({
    pull(controller) {
      const value = ++pulls;
      controller.enqueue(value);
      if (value === 2) controller.close();
    }
  }, { highWaterMark: 0 });
  const reader = stream.getReader();
  await nextTurn();
  equal(pulls, 0, "pulls without demand");
  checkRead(await reader.read(), 1, false, "first demand");
  await nextTurn();
  equal(pulls, 1, "pulls between reads");
  checkRead(await reader.read(), 2, false, "second demand");
  checkRead(await reader.read(), undefined, true, "end");
  equal(pulls, 2, "total pulls");
});

test("a larger high water mark bounds prefetch and refill", async () => {
  let pulls = 0;
  let controller;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
    },
    pull(value) {
      value.enqueue(++pulls);
    }
  }, { highWaterMark: 3 });
  await nextTurn();
  equal(pulls, 3, "prefetch count");
  equal(controller.desiredSize, 0, "prefetched desired size");
  const reader = stream.getReader();
  checkRead(await reader.read(), 1, false, "first chunk");
  await nextTurn();
  equal(pulls, 4, "refill count");
  equal(controller.desiredSize, 0, "refilled desired size");
  await reader.cancel();
});

test("asynchronous pulls never overlap with concurrent reads", async () => {
  const firstPull = deferred();
  const release = deferred();
  let pulls = 0;
  let active = 0;
  let maximum = 0;
  const stream = new ReadableStream({
    async pull(controller) {
      const value = ++pulls;
      active++;
      maximum = Math.max(maximum, active);
      try {
        if (value === 1) {
          firstPull.resolve();
          await release.promise;
        }
        controller.enqueue(value);
        if (value === 3) controller.close();
      } finally {
        active--;
      }
    }
  }, { highWaterMark: 0 });
  const reader = stream.getReader();
  const reads = [reader.read(), reader.read(), reader.read()];
  await firstPull.promise;
  await nextTurn();
  equal(pulls, 1, "pulls while first pull is pending");
  equal(active, 1, "active pulls");
  release.resolve();
  const results = await Promise.all(reads);
  for (let i = 0; i < results.length; i++) {
    checkRead(results[i], i + 1, false, `concurrent read ${i}`);
  }
  equal(maximum, 1, "maximum concurrent pulls");
  equal(pulls, 3, "total pulls");
  equal(await reader.closed, undefined, "closed result");
});

test("a pull that produces nothing does not busy-loop", async () => {
  let pulls = 0;
  let controller;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
    },
    pull() {
      pulls++;
    }
  });
  await nextTurn();
  equal(pulls, 1, "initial empty pull");
  await nextTurn();
  equal(pulls, 1, "idle pull count");
  const reader = stream.getReader();
  const read = reader.read();
  await nextTurn();
  equal(pulls, 2, "pull after demand");
  controller.enqueue("available");
  controller.close();
  checkRead(await read, "available", false, "delayed production");
  equal(await reader.closed, undefined, "closed result");
});

test("CountQueuingStrategy counts chunks independently of their size", async () => {
  const strategy = new CountQueuingStrategy({ highWaterMark: 2 });
  equal(strategy.highWaterMark, 2, "count high water mark");
  equal(strategy.size(), 1, "missing chunk size");
  equal(strategy.size(new Uint8Array(100)), 1, "typed array chunk size");
  equal(strategy.size(null), 1, "null chunk size");
  let controller;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
      controller.enqueue("a");
      equal(controller.desiredSize, 1, "one chunk");
      controller.enqueue("longer");
      equal(controller.desiredSize, 0, "two chunks");
      controller.enqueue("c");
      equal(controller.desiredSize, -1, "overfull queue");
    }
  }, strategy);
  const reader = stream.getReader();
  checkRead(await reader.read(), "a", false, "first chunk");
  equal(controller.desiredSize, 0, "after first read");
  checkRead(await reader.read(), "longer", false, "second chunk");
  equal(controller.desiredSize, 1, "after second read");
  controller.close();
  checkRead(await reader.read(), "c", false, "last chunk");
  equal(await reader.closed, undefined, "closed result");
});

test("ByteLengthQueuingStrategy uses the chunk byteLength", async () => {
  const strategy = new ByteLengthQueuingStrategy({ highWaterMark: 5 });
  equal(strategy.highWaterMark, 5, "byte high water mark");
  const first = new Uint8Array([9, 1, 2, 9]).subarray(1, 3);
  const second = new Uint16Array([3, 4]);
  equal(strategy.size(first), 2, "subview byte length");
  equal(strategy.size(second), 4, "typed array byte length");
  equal(strategy.size(new ArrayBuffer(7)), 7, "buffer byte length");
  equal(strategy.size({ byteLength: 11 }), 11, "custom byte length");
  let controller;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
      controller.enqueue(first);
      equal(controller.desiredSize, 3, "first byte charge");
      controller.enqueue(second);
      equal(controller.desiredSize, -1, "second byte charge");
    }
  }, strategy);
  const reader = stream.getReader();
  checkRead(await reader.read(), first, false, "first byte chunk");
  equal(controller.desiredSize, 1, "remaining byte capacity");
  checkRead(await reader.read(), second, false, "second byte chunk");
  equal(controller.desiredSize, 5, "empty byte queue");
  controller.close();
  equal(await reader.closed, undefined, "closed result");
});

test("custom size algorithms account for fractional queue sizes", async () => {
  let controller;
  let calls = 0;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
    }
  }, {
    highWaterMark: 2.5,
    size(chunk) {
      calls++;
      return chunk.weight;
    }
  });
  const first = { weight: 0.5 };
  const second = { weight: 3 };
  equal(controller.desiredSize, 2.5, "initial capacity");
  controller.enqueue(first);
  equal(controller.desiredSize, 2, "first charge");
  controller.enqueue(second);
  equal(controller.desiredSize, -1, "second charge");
  equal(calls, 2, "size calls");
  const reader = stream.getReader();
  checkRead(await reader.read(), first, false, "first weighted chunk");
  equal(controller.desiredSize, -0.5, "first restored capacity");
  checkRead(await reader.read(), second, false, "second weighted chunk");
  equal(controller.desiredSize, 2.5, "restored capacity");
  equal(calls, 2, "size calls after reads");
  controller.close();
  equal(await reader.closed, undefined, "closed result");
});

test("direct delivery to a pending read bypasses the size algorithm", async () => {
  let controller;
  let calls = 0;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
    }
  }, {
    highWaterMark: 0,
    size() {
      calls++;
      return 1;
    }
  });
  const reader = stream.getReader();
  const read = reader.read();
  controller.enqueue("direct");
  checkRead(await read, "direct", false, "direct chunk");
  equal(calls, 0, "direct size calls");
  equal(controller.desiredSize, 0, "direct desired size");
  controller.enqueue("queued");
  equal(calls, 1, "queued size calls");
  equal(controller.desiredSize, -1, "queued desired size");
  controller.close();
  checkRead(await reader.read(), "queued", false, "queued chunk");
  equal(await reader.closed, undefined, "closed result");
});

test("invalid high water marks and size callbacks are rejected", () => {
  for (const highWaterMark of [-1, -Infinity, NaN]) {
    throws(() => new ReadableStream({}, { highWaterMark }),
           RangeError, `high water mark ${highWaterMark}`);
  }
  throws(() => new ReadableStream({}, { size: 1 }),
         TypeError, "non-callable size");
  throws(() => new ReadableStream({}, { size: null }),
         TypeError, "null size");
});

test("queuing strategies require highWaterMark and convert numeric values", () => {
  for (const Strategy of [CountQueuingStrategy, ByteLengthQueuingStrategy]) {
    throws(() => new Strategy(), TypeError, "missing strategy options");
    throws(() => new Strategy({}), TypeError, "missing high water mark");
    const strategy = new Strategy({ highWaterMark: "3.5" });
    equal(strategy.highWaterMark, 3.5, "converted high water mark");
    equal(strategy.size, strategy.size, "stable size function");
  }
});

test("invalid chunk sizes throw and error the stream", async () => {
  for (const size of [-1, NaN, Infinity, -Infinity]) {
    let controller;
    const stream = new ReadableStream({
      start(value) {
        controller = value;
      }
    }, {
      size() {
        return size;
      }
    });
    const reader = stream.getReader();
    const closed = rejects(reader.closed, RangeError, `closed for ${size}`);
    throws(() => controller.enqueue("invalid"),
           RangeError, `enqueue size ${size}`);
    await closed;
    await rejects(reader.read(), RangeError, `read for ${size}`);
    equal(controller.desiredSize, null, `desired size for ${size}`);
  }
});

test("a throwing size algorithm errors the stream with the same reason", async () => {
  const failure = new Error("size failed");
  let controller;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
    }
  }, {
    size() {
      throw failure;
    }
  });
  const reader = stream.getReader();
  const closed = rejects(reader.closed, failure, "size failure closed");
  throws(() => controller.enqueue("chunk"), failure, "size failure enqueue");
  await closed;
  await rejects(reader.read(), failure, "size failure read");
});

test("non-callable underlying source callbacks are rejected", () => {
  for (const name of ["start", "pull", "cancel"]) {
    throws(() => new ReadableStream({ [name]: 42 }),
           TypeError, `non-callable ${name}`);
  }
});

test("for-await consumes all chunks and releases the lock", async () => {
  let cancellations = 0;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue("a");
      controller.enqueue("b");
      controller.enqueue("c");
      controller.close();
    },
    cancel() {
      cancellations++;
    }
  });
  const chunks = [];
  for await (const chunk of stream) {
    equal(stream.locked, true, "iteration lock");
    chunks.push(chunk);
  }
  equal(chunks.length, 3, "iteration count");
  equal(chunks.join(""), "abc", "iteration order");
  equal(stream.locked, false, "lock after iteration");
  equal(cancellations, 0, "normal iteration cancellations");
});

test("breaking async iteration cancels the stream and releases the lock", async () => {
  let cancellations = 0;
  let reason = "unset";
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue("first");
      controller.enqueue("discard");
    },
    cancel(value) {
      cancellations++;
      reason = value;
    }
  });
  for await (const chunk of stream) {
    equal(chunk, "first", "first iteration chunk");
    break;
  }
  equal(cancellations, 1, "break cancellations");
  equal(reason, undefined, "break cancellation reason");
  equal(stream.locked, false, "lock after break");
  const reader = stream.getReader();
  checkRead(await reader.read(), undefined, true, "cancelled iteration end");
});

test("values with preventCancel preserves unread chunks after break", async () => {
  let cancellations = 0;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue("first");
      controller.enqueue("second");
      controller.close();
    },
    cancel() {
      cancellations++;
    }
  });
  for await (const chunk of stream.values({ preventCancel: true })) {
    equal(chunk, "first", "first iteration chunk");
    break;
  }
  equal(cancellations, 0, "prevented cancellation");
  equal(stream.locked, false, "lock after break");
  const reader = stream.getReader();
  checkRead(await reader.read(), "second", false, "preserved chunk");
  checkRead(await reader.read(), undefined, true, "end");
});

test("async iterator return forwards the reason and releases the lock", async () => {
  const reason = { stop: true };
  let received;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue("first");
    },
    cancel(value) {
      received = value;
    }
  });
  const iterator = stream[Symbol.asyncIterator]();
  equal(iterator[Symbol.asyncIterator](), iterator, "iterator identity");
  equal(stream.locked, true, "iterator lock");
  throws(() => stream.getReader(), TypeError, "reader during iteration");
  throws(() => stream.values(), TypeError, "second iterator");
  checkRead(await iterator.next(), "first", false, "iterator chunk");
  checkRead(await iterator.return(reason), reason, true, "iterator return");
  equal(received, reason, "iterator cancellation reason");
  equal(stream.locked, false, "returned iterator lock");
  checkRead(await iterator.next(), undefined, true, "next after return");
});

test("concurrent iterator next calls preserve order", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(1);
      controller.enqueue(2);
      controller.close();
    }
  });
  const iterator = stream.values();
  const results = await Promise.all([
    iterator.next(), iterator.next(), iterator.next()
  ]);
  checkRead(results[0], 1, false, "first iterator result");
  checkRead(results[1], 2, false, "second iterator result");
  checkRead(results[2], undefined, true, "iterator end");
  equal(stream.locked, false, "completed iterator lock");
  checkRead(await iterator.next(), undefined, true, "repeated iterator end");
});

test("async iteration propagates source errors and releases the lock", async () => {
  const failure = new Error("iteration failed");
  let controller;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
      controller.enqueue("first");
    }
  });
  const iterator = stream.values();
  checkRead(await iterator.next(), "first", false, "first iterator chunk");
  const next = rejects(iterator.next(), failure, "iterator error");
  controller.error(failure);
  await next;
  equal(stream.locked, false, "errored iterator lock");
  checkRead(await iterator.next(), undefined, true, "finished iterator");
});

test("iterator return propagates cancellation failure and unlocks", async () => {
  const failure = new Error("iterator cleanup failed");
  const stream = new ReadableStream({
    cancel() {
      return Promise.reject(failure);
    }
  });
  const iterator = stream.values();
  await rejects(iterator.return("stop"), failure, "iterator return failure");
  equal(stream.locked, false, "lock after failed return");
  const reader = stream.getReader();
  checkRead(await reader.read(), undefined, true, "closed after failed return");
});

// Keep the event loop alive if an asynchronous operation never settles.
const timeout = setTimeout(() => {
  throw new Error("READABLE STREAM FAIL timed out waiting for checks");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`readable stream done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("ReadableStream compatibility checks failed");
});
