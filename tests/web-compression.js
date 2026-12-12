// Phase 10.8: standalone CompressionStream and DecompressionStream compatibility checks.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`COMPRESSION FAIL ${name}: ${error}`);
  }));
}

function equal(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

function checkBytes(bytes, expected) {
  equal(bytes.length, expected.length, "byte length");
  expected.forEach((value, i) => equal(bytes[i], value, `byte ${i}`));
}

async function collect(readable) {
  const reader = readable.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      equal(value instanceof Uint8Array, true, "output chunk type");
      chunks.push(value);
      length += value.length;
    }
  } finally {
    reader.releaseLock();
  }

  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

async function writeChunks(writable, chunks) {
  const writer = writable.getWriter();
  try {
    for (const chunk of chunks) {
      await writer.write(chunk);
    }
    await writer.close();
  } finally {
    writer.releaseLock();
  }
}

async function transform(stream, chunks) {
  // Drain concurrently so writable backpressure cannot stall the test.
  const [bytes] = await Promise.all([
    collect(stream.readable),
    writeChunks(stream.writable, chunks)
  ]);
  return bytes;
}

async function expectDecompressionFailure(format, bytes) {
  const stream = new DecompressionStream(format);
  const [read, write] = await Promise.allSettled([
    collect(stream.readable),
    writeChunks(stream.writable, [bytes])
  ]);
  equal(read.status, "rejected", "readable rejects invalid input");
  if (write.status === "rejected") {
    equal(write.reason !== undefined, true, "writable rejection reason");
  }
}

// Independent zlib-compatible fixtures for the five ASCII bytes "hello".
const fixtures = {
  gzip: new Uint8Array([
    0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03,
    0xcb, 0x48, 0xcd, 0xc9, 0xc9, 0x07, 0x00,
    0x86, 0xa6, 0x10, 0x36, 0x05, 0x00, 0x00, 0x00
  ]),
  deflate: new Uint8Array([
    0x78, 0x9c, 0xcb, 0x48, 0xcd, 0xc9, 0xc9, 0x07, 0x00,
    0x06, 0x2c, 0x02, 0x15
  ]),
  "deflate-raw": new Uint8Array([
    0xcb, 0x48, 0xcd, 0xc9, 0xc9, 0x07, 0x00
  ])
};

for (const format of ["gzip", "deflate", "deflate-raw"]) {
  const fixture = fixtures[format];

  test(`${format} empty and multi-chunk binary round trips`, async () => {
    const empty = await transform(new CompressionStream(format), []);
    equal(empty.length > 0, true, "empty stream has encoded data");
    checkBytes(await transform(new DecompressionStream(format), [empty]), []);

    const source = new Uint8Array([
      99, 0, 1, 127, 128, 254, 255, 65, 66, 67, 0, 255, 88
    ]);
    const compressed = await transform(new CompressionStream(format), [
      source.subarray(1, 4),
      source.subarray(4, 7),
      source.subarray(7, 12)
    ]);
    equal(compressed.length > 0, true, "compressed byte length");

    const middle = Math.floor(compressed.length / 2);
    const decoded = await transform(new DecompressionStream(format), [
      compressed.subarray(0, middle),
      compressed.subarray(middle)
    ]);
    checkBytes(decoded, [0, 1, 127, 128, 254, 255, 65, 66, 67, 0, 255]);
  });

  test(`${format} decodes known valid data across chunk boundaries`, async () => {
    const decoded = await transform(new DecompressionStream(format), [
      fixture.subarray(0, 1),
      fixture.subarray(1, 3),
      fixture.subarray(3, fixture.length - 1),
      fixture.subarray(fixture.length - 1)
    ]);
    checkBytes(decoded, [104, 101, 108, 108, 111]);
  });

  test(`${format} rejects a truncated stream`, async () => {
    await expectDecompressionFailure(format, fixture.slice(0, -2));
  });

  test(`${format} rejects malformed input`, async () => {
    // Invalid wrapper headers and a reserved DEFLATE block type.
    await expectDecompressionFailure(format, new Uint8Array([
      0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff
    ]));
  });
}

// Keep the event loop alive if a stream operation never settles.
const timeout = setTimeout(() => {
  throw new Error("COMPRESSION FAIL timed out waiting for streams");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`compression done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("Compression compatibility checks failed");
});
