// Phase 10.7: standalone Blob compatibility checks. Run with node tests/web-blob.js.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`BLOB FAIL ${name}: ${error}`);
  }));
}

function equal(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

function checkBytes(buffer, expected) {
  equal(buffer instanceof ArrayBuffer, true, "ArrayBuffer result");
  const bytes = new Uint8Array(buffer);
  equal(bytes.length, expected.length, "byte length");
  expected.forEach((value, i) => equal(bytes[i], value, `byte ${i}`));
}

test("construction copies only the typed array subview", async () => {
  const source = new Uint8Array([99, 0, 128, 255, 88]);
  const blob = new Blob([source.subarray(1, 4)]);
  source.fill(42);
  equal(blob.size, 3, "subview size");
  checkBytes(await blob.arrayBuffer(), [0, 128, 255]);
});

test("string parts use UTF-8 byte lengths and preserve order", async () => {
  const blob = new Blob(["Aé", new Uint8Array([0]), "🌍"]);
  equal(blob.size, 8, "UTF-8 size");
  equal(await blob.text(), "Aé\0🌍", "decoded text");
  checkBytes(await blob.arrayBuffer(), [65, 0xc3, 0xa9, 0, 0xf0, 0x9f, 0x8c, 0x8d]);
});

test("type lowercases printable ASCII and rejects invalid characters", () => {
  equal(new Blob().type, "", "default type");
  equal(new Blob([], { type: "Text/PLAIN; Charset=UTF-8" }).type,
        "text/plain; charset=utf-8", "normalized type");
  for (const type of ["text/\tplain", "text/\x7f", "text/é"]) {
    equal(new Blob([], { type }).type, "", JSON.stringify(type));
  }
});

test("negative slice offsets count bytes from the end", async () => {
  const blob = new Blob(["éabcd"], { type: "text/plain" });
  const part = blob.slice(-5, -2, "APPLICATION/Octet-Stream");
  equal(part.type, "application/octet-stream", "slice type");
  equal(part.size, 3, "slice size");
  checkBytes(await part.arrayBuffer(), [0xa9, 97, 98]);
  equal(await blob.slice(-2).text(), "cd", "omitted end");
  equal(await blob.slice(-99, -4).text(), "é", "clamped start");
  equal(blob.slice().type, "", "slice without a type");
});

test("equal, reversed and out-of-range bounds produce empty slices", async () => {
  const blob = new Blob(["abcd"]);
  for (const [start, end] of [[2, 2], [3, 1], [5, 9], [-8, -6]]) {
    const part = blob.slice(start, end);
    equal(part.size, 0, `slice(${start}, ${end}) size`);
    equal(await part.text(), "", "empty text");
    checkBytes(await part.arrayBuffer(), []);
  }
});

test("each arrayBuffer is independent of other buffers and text reads", async () => {
  const blob = new Blob(["abc"]);
  const [first, second, text] = await Promise.all([
    blob.arrayBuffer(), blob.arrayBuffer(), blob.text()
  ]);
  equal(text, "abc", "concurrent text");
  equal(first === second, false, "shared buffer identity");
  checkBytes(first, [97, 98, 99]);
  new Uint8Array(first).fill(0);
  checkBytes(second, [97, 98, 99]);
  equal(await blob.text(), "abc", "text after mutation");
  checkBytes(await blob.arrayBuffer(), [97, 98, 99]);
});

test("nested slices share no writable bytes with readers", async () => {
  const slice = new Blob(["012345"]).slice(1, 5).slice(1, -1);
  const bytes = await slice.bytes();
  bytes.fill(0);
  equal(await slice.text(), "23", "nested slice");
  equal(await new Blob([slice, slice]).text(), "2323", "nested parts");
});

test("UTF-8 replacement and byte order mark", async () => {
  const blob = new Blob([new Uint8Array([239, 187, 191, 255]), "\ud800"]);
  equal(await blob.text(), "\ufffd\ufffd", "replacement");
});

test("streamed slices preserve boundaries and own their chunks", async () => {
  const blob = new Blob([new Uint8Array(131075).fill(7)]).slice(1, -1);
  let count = 0;
  for await (const chunk of blob.stream()) {
    equal(chunk.every(value => value === 7), true, "chunk data");
    count += chunk.byteLength;
    chunk.fill(0);
  }
  equal(count, blob.size, "stream length");
  equal((await blob.bytes()).every(value => value === 7), true, "original data");
  equal((await new Blob().stream().getReader().read()).done, true, "empty stream");
});

// Keep the event loop alive if a read never settles.
const timeout = setTimeout(() => {
  throw new Error("BLOB FAIL timed out waiting for reads");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`blob done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("Blob compatibility checks failed");
});
