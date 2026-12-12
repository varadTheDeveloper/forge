// Phase 10.8: standalone TransformStream compatibility checks. Run with node tests/web-transform-stream.js.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`TRANSFORM STREAM FAIL ${name}: ${error}`);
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

function openStream(transformer) {
  const stream = new TransformStream(transformer);
  return {
    reader: stream.readable.getReader(),
    writer: stream.writable.getWriter()
  };
}

async function readChunk(reader, expected) {
  const result = await reader.read();
  equal(result.done, false, "chunk done");
  equal(result.value, expected, "chunk value");
}

async function readEnd(reader) {
  const result = await reader.read();
  equal(result.done, true, "stream done");
  equal(result.value, undefined, "end value");
}

test("default transform preserves chunk identity and order", async () => {
  const { reader, writer } = openStream();
  const object = { value: 42 };
  for (const chunk of [object, "hello", 0, null, undefined]) {
    await Promise.all([writer.write(chunk), readChunk(reader, chunk)]);
  }
  await writer.close();
  await readEnd(reader);
});

test("closing an empty stream closes both sides", async () => {
  const { reader, writer } = openStream();
  await writer.close();
  await Promise.all([reader.closed, writer.closed]);
  await readEnd(reader);
});

test("start enqueues before the first input", async () => {
  const { reader, writer } = openStream({
    start(controller) {
      controller.enqueue("first");
    }
  });
  await readChunk(reader, "first");
  await Promise.all([writer.write("second"), readChunk(reader, "second")]);
  await writer.close();
  await readEnd(reader);
});

test("flush enqueues after the last input", async () => {
  const { reader, writer } = openStream({
    flush(controller) {
      controller.enqueue("last");
    }
  });
  await Promise.all([writer.write("first"), readChunk(reader, "first")]);
  await writer.close();
  await readChunk(reader, "last");
  await readEnd(reader);
});

test("transform can emit multiple chunks per input", async () => {
  const { reader, writer } = openStream({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      controller.enqueue(chunk * 2);
    }
  });
  await Promise.all([writer.write(7), readChunk(reader, 7)]);
  await readChunk(reader, 14);
  await writer.close();
  await readEnd(reader);
});

test("transform can discard chunks", async () => {
  const { reader, writer } = openStream({
    transform(chunk, controller) {
      if (chunk > 0) controller.enqueue(chunk);
    }
  });
  const read = readChunk(reader, 3);
  await writer.write(-1);
  await writer.write(3);
  await read;
  await writer.close();
  await readEnd(reader);
});

test("default backpressure waits for readable demand", async () => {
  let transformed = false;
  const { reader, writer } = openStream({
    transform(chunk, controller) {
      transformed = true;
      controller.enqueue(chunk);
    }
  });
  await writer.ready;
  const write = writer.write("held");
  equal(writer.desiredSize, 0, "queued write desiredSize");
  await new Promise(resolve => setTimeout(resolve, 0));
  equal(transformed, false, "transform before read");
  await Promise.all([write, readChunk(reader, "held")]);
  equal(transformed, true, "transform after read");
  await writer.ready;
  equal(writer.desiredSize, 1, "restored desiredSize");
  await writer.close();
  await readEnd(reader);
});

test("async transform delays write completion", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { reader, writer } = openStream({
    async transform(chunk, controller) {
      controller.enqueue(chunk);
      await gate;
    }
  });
  let completed = false;
  const write = writer.write(42).then(() => { completed = true; });
  await readChunk(reader, 42);
  equal(completed, false, "write before transform resolves");
  release();
  await write;
  equal(completed, true, "write after transform resolves");
  await writer.close();
  await readEnd(reader);
});

test("thrown transform error reaches both sides", async () => {
  const reason = new Error("transform failed");
  const { reader, writer } = openStream({
    transform() {
      throw reason;
    }
  });
  await Promise.all([
    rejects(reader.read(), reason, "read"),
    rejects(writer.write("input"), reason, "write"),
    rejects(reader.closed, reason, "reader closed"),
    rejects(writer.closed, reason, "writer closed")
  ]);
});

test("rejected flush errors the readable and writable sides", async () => {
  const reason = new Error("flush failed");
  const { reader, writer } = openStream({
    flush() {
      return Promise.reject(reason);
    }
  });
  await Promise.all([
    rejects(reader.read(), reason, "read"),
    rejects(writer.close(), reason, "close"),
    rejects(reader.closed, reason, "reader closed"),
    rejects(writer.closed, reason, "writer closed")
  ]);
});

test("termination closes readable and errors writable", async () => {
  const { reader, writer } = openStream({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      controller.terminate();
    }
  });
  const closed = writer.closed.catch(error => error);
  await Promise.all([writer.write("final"), readChunk(reader, "final")]);
  await readEnd(reader);
  await reader.closed;
  const reason = await closed;
  equal(reason instanceof TypeError, true, "termination error");
  await rejects(writer.write("late"), reason, "write after termination");
});

test("readable cancellation rejects a backpressured write", async () => {
  const reason = new Error("cancelled");
  const { reader, writer } = openStream();
  await writer.ready;
  const write = writer.write("pending");
  await Promise.all([
    rejects(write, reason, "pending write"),
    rejects(writer.closed, reason, "writer closed"),
    reader.cancel(reason)
  ]);
  await reader.closed;
  await readEnd(reader);
});

// Keep the event loop alive if a stream operation never settles.
async function pump(stream, chunks) {
  const writer = stream.writable.getWriter();
  const output = [];
  const drain = (async () => {
    for await (const value of stream.readable) output.push(value);
  })();
  const fill = (async () => {
    for (const chunk of chunks) await writer.write(chunk);
    await writer.close();
  })();
  await Promise.all([drain, fill]);
  return output;
}

test("UTF-8 encoding pairs surrogates across empty chunks and flushes a lone surrogate", async () => {
  const encoder = new TextEncoderStream();
  equal(encoder.encoding, "utf-8", "encoding");
  const output = await pump(encoder, ["A\ud83c", "", "\udf0d", "\ud800"]);
  equal(output.flatMap(bytes => Array.from(bytes)).join(","), "65,240,159,140,141,239,191,189", "UTF-8 bytes");
});

test("UTF-8 decoder handles a split BOM and split code points", async () => {
  const decoder = new TextDecoderStream();
  equal(decoder.fatal, false, "default fatal");
  equal(decoder.ignoreBOM, false, "default BOM handling");
  const output = await pump(decoder, [new Uint8Array([239]), new Uint8Array([187,191,240]),
                                     new Uint8Array([159,140]), new Uint8Array([141,195])]);
  equal(output.join(""), "\ud83c\udf0d\ufffd", "decoded text");
});

test("fatal decoder rejects truncated final sequences", async () => {
  let failure;
  try {
    await pump(new TextDecoderStream("utf-8", { fatal: true }), [new Uint8Array([195])]);
  } catch (error) {
    failure = error;
  }
  equal(failure instanceof TypeError, true, "fatal decoding");
});

const timeout = setTimeout(() => {
  throw new Error("TRANSFORM STREAM FAIL timed out waiting for operations");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`transform stream done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("TransformStream compatibility checks failed");
});
