// Phase 10.8: standalone byte stream and BYOB compatibility checks.
// Run with node tests/web-byob.js or Forge.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`BYOB FAIL ${name}: ${error}`);
  }));
}

function equal(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

function checkBytes(view, expected) {
  equal(ArrayBuffer.isView(view), true, "view result");
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  equal(bytes.length, expected.length, "byte length");
  expected.forEach((value, i) => equal(bytes[i], value, `byte ${i}`));
}

function throws(body, type, label) {
  try {
    body();
  } catch (error) {
    equal(error instanceof type, true, label);
    return;
  }
  throw new Error(`${label}: expected ${type.name}`);
}

async function rejects(promise, expected, label) {
  try {
    await promise;
  } catch (error) {
    if (typeof expected === "function") {
      equal(error instanceof expected, true, label);
    } else {
      equal(error, expected, label);
    }
    return;
  }
  throw new Error(`${label}: expected rejection`);
}

function byteStream(options = {}) {
  return new ReadableStream({ type: "bytes", ...options });
}

function byob(stream) {
  return stream.getReader({ mode: "byob" });
}

test("default reader preserves enqueued subview and detaches source", async () => {
  const source = new Uint8Array([99, 1, 2, 3, 88]);
  const reader = byteStream({
    start(controller) {
      controller.enqueue(source.subarray(1, 4));
      controller.close();
    }
  }).getReader();
  equal(source.buffer.byteLength, 0, "detached source");
  const { value, done } = await reader.read();
  equal(done, false, "chunk done");
  equal(value instanceof Uint8Array, true, "chunk type");
  equal(value.byteOffset, 1, "chunk offset");
  checkBytes(value, [1, 2, 3]);
  equal((await reader.read()).done, true, "end");
});

test("BYOB read detaches input and preserves destination offset", async () => {
  const reader = byob(byteStream({
    start(controller) {
      controller.enqueue(new Uint8Array([4, 5, 6]));
      controller.close();
    }
  }));
  const input = new Uint8Array([90, 91, 0, 0, 0, 92]);
  const read = reader.read(input.subarray(2, 5));
  equal(input.buffer.byteLength, 0, "detached input");
  const { value, done } = await read;
  equal(done, false, "chunk done");
  equal(value.byteOffset, 2, "destination offset");
  checkBytes(value, [4, 5, 6]);
  checkBytes(new Uint8Array(value.buffer), [90, 91, 4, 5, 6, 92]);
});

test("respond commits a partial fill and invalidates the request", async () => {
  let request;
  const reader = byob(byteStream({
    pull(controller) {
      request = controller.byobRequest;
      equal(request.view.byteLength, 8, "request capacity");
      request.view.set([10, 11]);
      request.respond(2);
      controller.close();
    }
  }));
  const { value, done } = await reader.read(new Uint8Array(8));
  equal(done, false, "partial done");
  checkBytes(value, [10, 11]);
  equal(request.view, null, "invalidated view");
  throws(() => request.respond(1), TypeError, "stale request");
});

test("respondWithNewView accepts a shorter matching subview", async () => {
  const reader = byob(byteStream({
    pull(controller) {
      const request = controller.byobRequest;
      equal(request.view.byteOffset, 3, "request offset");
      const view = request.view.subarray(0, 2);
      view.set([21, 22]);
      request.respondWithNewView(view);
      controller.close();
    }
  }));
  const { value, done } = await reader.read(new Uint8Array(new ArrayBuffer(9), 3, 4));
  equal(done, false, "chunk done");
  equal(value.byteOffset, 3, "returned offset");
  checkBytes(value, [21, 22]);
});

test("queued bytes span multiple BYOB reads without loss", async () => {
  const reader = byob(byteStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3, 4, 5]));
      controller.close();
    }
  }));
  checkBytes((await reader.read(new Uint8Array(2))).value, [1, 2]);
  checkBytes((await reader.read(new Uint8Array(2))).value, [3, 4]);
  checkBytes((await reader.read(new Uint8Array(2))).value, [5]);
  equal((await reader.read(new Uint8Array(2))).done, true, "drained");
});

test("close resolves a pending BYOB read with an empty view", async () => {
  const reader = byob(byteStream({
    pull(controller) {
      const request = controller.byobRequest;
      controller.close();
      request.respond(0);
    }
  }));
  const { value, done } = await reader.read(new Uint8Array(4));
  equal(done, true, "closed");
  equal(value instanceof Uint8Array, true, "empty view type");
  checkBytes(value, []);
  await reader.closed;
});

test("cancel settles pending read and forwards the exact reason", async () => {
  const reason = { message: "stop" };
  let received;
  const reader = byob(byteStream({
    cancel(value) { received = value; }
  }));
  const read = reader.read(new Uint8Array(4));
  await reader.cancel(reason);
  const { value, done } = await read;
  equal(received, reason, "cancel reason");
  equal(done, true, "cancelled");
  equal(value, undefined, "cancelled value");
  await reader.closed;
});

test("multi-byte reads accumulate responses until element alignment", async () => {
  let pulls = 0;
  const reader = byob(byteStream({
    pull(controller) {
      const request = controller.byobRequest;
      equal(request.view.byteOffset, pulls, "remaining offset");
      request.view[0] = 30 + pulls++;
      request.respond(1);
      if (pulls === 2) controller.close();
    }
  }));
  const { value, done } = await reader.read(new Uint16Array(2));
  equal(done, false, "aligned done");
  equal(value instanceof Uint16Array, true, "element type");
  equal(value.length, 1, "element count");
  checkBytes(value, [30, 31]);
  equal(pulls, 2, "pull count");
});

test("unaligned trailing bytes remain available to a byte reader", async () => {
  const reader = byob(byteStream({
    start(controller) {
      controller.enqueue(new Uint8Array([40, 41, 42]));
      controller.close();
    }
  }));
  const first = await reader.read(new Uint16Array(2));
  equal(first.value instanceof Uint16Array, true, "aligned type");
  checkBytes(first.value, [40, 41]);
  checkBytes((await reader.read(new Uint8Array(2))).value, [42]);
  equal((await reader.read(new Uint8Array(1))).done, true, "drained");
});

test("close with an incomplete element errors the stream", async () => {
  const reader = byob(byteStream({
    pull(controller) {
      const request = controller.byobRequest;
      request.view[0] = 50;
      request.respond(1);
      throws(() => controller.close(), TypeError, "unaligned close");
    }
  }));
  await Promise.all([
    rejects(reader.read(new Uint16Array(1)), TypeError, "read error"),
    rejects(reader.closed, TypeError, "closed error")
  ]);
});

test("autoAllocateChunkSize supplies a request for default reads", async () => {
  const reader = byteStream({
    autoAllocateChunkSize: 16,
    pull(controller) {
      const request = controller.byobRequest;
      equal(request.view.byteLength, 16, "allocated capacity");
      request.view.set([60, 61, 62]);
      request.respond(3);
      controller.close();
    }
  }).getReader();
  const { value, done } = await reader.read();
  equal(done, false, "chunk done");
  checkBytes(value, [60, 61, 62]);
  equal((await reader.read()).done, true, "end");
});

test("invalid responses leave the request usable", async () => {
  const reader = byob(byteStream({
    pull(controller) {
      const request = controller.byobRequest;
      throws(() => request.respond(0), TypeError, "zero response");
      throws(() => request.respond(5), RangeError, "oversized response");
      throws(() => request.respondWithNewView(request.view.subarray(1)),
             RangeError, "wrong offset");
      request.view[0] = 70;
      request.respond(1);
      controller.close();
    }
  }));
  checkBytes((await reader.read(new Uint8Array(4))).value, [70]);
});

test("invalid views reject and source errors preserve identity", async () => {
  const reason = new Error("source failed");
  let controller;
  const reader = byob(byteStream({
    start(value) { controller = value; }
  }));
  await rejects(reader.read(new Uint8Array(0)), TypeError, "empty view");
  const read = reader.read(new Uint8Array(4));
  controller.error(reason);
  await Promise.all([
    rejects(read, reason, "pending read"),
    rejects(reader.closed, reason, "closed"),
    rejects(reader.read(new Uint8Array(1)), reason, "future read")
  ]);
});

test("Blob.stream supports BYOB reads across UTF-8 boundaries", async () => {
  const reader = byob(new Blob(["Aé", new Uint8Array([0, 255])]).stream());
  const bytes = [];
  for (;;) {
    const { value, done } = await reader.read(new Uint8Array(2));
    if (done) {
      checkBytes(value, []);
      break;
    }
    equal(value.byteLength > 0 && value.byteLength <= 2, true, "chunk size");
    bytes.push(...value);
  }
  checkBytes(new Uint8Array(bytes), [65, 0xc3, 0xa9, 0, 255]);
});

test("byte tee has independent buffers", async () => {
  const [left, right] = new Blob(["abc"]).stream().tee();
  const a = await left.getReader().read();
  a.value.fill(0);
  const b = await byob(right).read(new Uint8Array(3));
  checkBytes(b.value, [97, 98, 99]);
});

test("minimum fill spans pulls and DataView offsets are preserved", async () => {
  let count = 0;
  const reader = byob(byteStream({
    pull(controller) {
      controller.enqueue(new Uint8Array([++count]));
      if (count === 4) controller.close();
    }
  }));
  const result = await reader.read(new DataView(new ArrayBuffer(8), 2, 5), { min: 4 });
  equal(result.value instanceof DataView, true, "DataView result");
  equal(result.value.byteOffset, 2, "DataView offset");
  equal(result.value.byteLength, 4, "minimum bytes");
  checkBytes(new Uint8Array(result.value.buffer, 2, 4), [1, 2, 3, 4]);
});

const timeout = setTimeout(() => {
  throw new Error("BYOB FAIL timed out waiting for reads");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`byob done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("BYOB compatibility checks failed");
});
