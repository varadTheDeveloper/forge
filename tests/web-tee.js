// Phase 10.8: standalone ReadableStream.tee and ReadableStream.from checks.
// Run with node tests/web-stream-tee.js.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`TEE FAIL ${name}: ${error}`);
  }));
}

function equal(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

async function rejects(promise, expected, label) {
  try {
    await promise;
  } catch (error) {
    equal(error, expected, label);
    return;
  }
  throw new Error(`${label}: expected rejection`);
}

function streamOf(...chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    }
  });
}

async function checkReads(reader, expected) {
  for (let i = 0; i < expected.length; i++) {
    const result = await reader.read();
    equal(result.done, false, `chunk ${i} done`);
    equal(result.value, expected[i], `chunk ${i} value`);
  }
  const end = await reader.read();
  equal(end.done, true, "end done");
  equal(end.value, undefined, "end value");
  await reader.closed;
}

test("tee returns two distinct unlocked branches and locks the source", async () => {
  const source = streamOf();
  const branches = source.tee();
  equal(Array.isArray(branches), true, "array result");
  equal(branches.length, 2, "branch count");
  equal(branches[0] === branches[1], false, "distinct branches");
  equal(source.locked, true, "source locked");
  for (const branch of branches) {
    equal(branch instanceof ReadableStream, true, "branch type");
    equal(branch.locked, false, "branch unlocked");
    await checkReads(branch.getReader(), []);
  }
});

test("tee rejects a locked source synchronously", async () => {
  const source = streamOf(1);
  const reader = source.getReader();
  let error;
  try {
    source.tee();
  } catch (caught) {
    error = caught;
  }
  equal(error instanceof TypeError, true, "locked source error");
  await checkReads(reader, [1]);
});

test("tee preserves chunk order and closure on both branches", async () => {
  const chunks = [0, false, "", null, undefined, "last"];
  const [left, right] = streamOf(...chunks).tee();
  await Promise.all([
    checkReads(left.getReader(), chunks),
    checkReads(right.getReader(), chunks)
  ]);
});

test("tee allows one branch to finish before the other starts", async () => {
  let next = 0;
  const source = new ReadableStream({
    pull(controller) {
      controller.enqueue(++next);
      if (next === 4) controller.close();
    }
  });
  const [left, right] = source.tee();
  await checkReads(right.getReader(), [1, 2, 3, 4]);
  await checkReads(left.getReader(), [1, 2, 3, 4]);
  equal(next, 4, "source pulls");
});

test("tee shares object identity between default stream branches", async () => {
  const chunk = { value: 1 };
  const [left, right] = streamOf(chunk).tee();
  const a = left.getReader();
  const b = right.getReader();
  const first = await a.read();
  equal(first.done, false, "first branch done");
  equal(first.value, chunk, "original chunk");
  first.value.value = 42;
  const second = await b.read();
  equal(second.done, false, "second branch done");
  equal(second.value, chunk, "shared chunk");
  equal(second.value.value, 42, "visible mutation");
  await Promise.all([checkReads(a, []), checkReads(b, [])]);
});

test("tee propagates a source error to both readers", async () => {
  const reason = new Error("source failed");
  let controller;
  const [left, right] = new ReadableStream({
    start(value) { controller = value; }
  }).tee();
  const a = left.getReader();
  const b = right.getReader();
  const results = [
    rejects(a.read(), reason, "left read"),
    rejects(b.read(), reason, "right read"),
    rejects(a.closed, reason, "left closed"),
    rejects(b.closed, reason, "right closed")
  ];
  controller.error(reason);
  await Promise.all(results);
});

test("canceling one branch leaves the other branch readable", async () => {
  let canceled = false;
  let controller;
  const [left, right] = new ReadableStream({
    start(value) { controller = value; },
    cancel() { canceled = true; }
  }).tee();
  let settled = false;
  const cancellation = left.cancel("unused").then(() => { settled = true; });
  await checkReads(left.getReader(), []);
  equal(settled, false, "cancellation pending");
  equal(canceled, false, "source still active");
  controller.enqueue("kept");
  controller.close();
  await checkReads(right.getReader(), ["kept"]);
  await cancellation;
  equal(settled, true, "cancellation fulfilled");
  equal(canceled, false, "source closed normally");
});

test("canceling both branches combines reasons in branch order", async () => {
  let calls = 0;
  let reasons;
  const [left, right] = new ReadableStream({
    cancel(value) {
      calls++;
      reasons = value;
    }
  }).tee();
  const first = { branch: 0 };
  const second = { branch: 1 };
  const rightCancel = right.cancel(second);
  equal(calls, 0, "single cancellation");
  await Promise.all([rightCancel, left.cancel(first)]);
  equal(calls, 1, "source cancellation count");
  equal(Array.isArray(reasons), true, "reason array");
  equal(reasons.length, 2, "reason count");
  equal(reasons[0], first, "left reason");
  equal(reasons[1], second, "right reason");
});

test("from consumes a synchronous iterable and awaits yielded promises", async () => {
  function* values() {
    yield 1;
    yield Promise.resolve(2);
    yield undefined;
    return 99;
  }
  const stream = ReadableStream.from(values());
  await checkReads(stream.getReader(), [1, 2, undefined]);
});

test("from consumes an asynchronous iterable in order", async () => {
  async function* values() {
    yield "first";
    await Promise.resolve();
    yield "second";
  }
  await checkReads(ReadableStream.from(values()).getReader(), ["first", "second"]);
});

test("from cancellation calls iterator return with the original reason", async () => {
  const reason = { stop: true };
  let calls = 0;
  let received;
  const iterator = {
    [Symbol.asyncIterator]() { return this; },
    async next() { return { value: 7, done: false }; },
    async return(value) {
      calls++;
      received = value;
      return { done: true };
    }
  };
  const reader = ReadableStream.from(iterator).getReader();
  equal((await reader.read()).value, 7, "first value");
  await reader.cancel(reason);
  equal(calls, 1, "return count");
  equal(received, reason, "return reason");
  await checkReads(reader, []);
});

test("from propagates a synchronous iterator exception", async () => {
  const reason = new Error("sync failure");
  function* values() { throw reason; }
  const reader = ReadableStream.from(values()).getReader();
  await Promise.all([
    rejects(reader.read(), reason, "sync read"),
    rejects(reader.closed, reason, "sync closed")
  ]);
});

test("from propagates an asynchronous iterator rejection", async () => {
  const reason = new Error("async failure");
  async function* values() {
    yield 1;
    throw reason;
  }
  const reader = ReadableStream.from(values()).getReader();
  equal((await reader.read()).value, 1, "value before error");
  await Promise.all([
    rejects(reader.read(), reason, "async read"),
    rejects(reader.closed, reason, "async closed")
  ]);
});

// Keep the event loop alive if a read or cancellation never settles.
const timeout = setTimeout(() => {
  throw new Error("TEE FAIL timed out waiting for streams");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`tee done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("ReadableStream compatibility checks failed");
});
