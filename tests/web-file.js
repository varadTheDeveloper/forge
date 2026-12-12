// Phase 10.7: standalone File compatibility checks. Run with node tests/web-file.js.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`FILE FAIL ${name}: ${error}`);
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

test("construction preserves name, type, size and timestamp", () => {
  const file = new File(["abc"], "Résumé.TXT", {
    type: "Text/PLAIN; Charset=UTF-8",
    lastModified: 1700000000123
  });
  equal(file.name, "Résumé.TXT", "name");
  equal(file.type, "text/plain; charset=utf-8", "normalized type");
  equal(file.size, 3, "size");
  equal(file.lastModified, 1700000000123, "lastModified");
});

test("empty files use default metadata and a current timestamp", async () => {
  const before = Date.now();
  const file = new File([], "");
  const after = Date.now();
  equal(file.name, "", "empty name");
  equal(file.type, "", "default type");
  equal(file.size, 0, "empty size");
  equal(Number.isInteger(file.lastModified), true, "integer timestamp");
  equal(file.lastModified >= before && file.lastModified <= after,
        true, "default timestamp range");
  equal(await file.text(), "", "empty text");
  checkBytes(await file.arrayBuffer(), []);
});

test("explicit zero and negative timestamps are preserved", () => {
  for (const lastModified of [0, -1, -1234567890123]) {
    const file = new File([], "time.txt", { lastModified });
    equal(file.lastModified, lastModified, "explicit timestamp");
  }
});

test("names are converted to strings and preserve path separators", () => {
  equal(new File([], 123).name, "123", "numeric name");
  equal(new File([], "dir/sub\\file.txt").name,
        "dir/sub\\file.txt", "path separators");
  equal(new File([], "🌍.txt").name, "🌍.txt", "Unicode name");
});

test("invalid MIME types become empty strings", () => {
  for (const type of ["text/\tplain", "text/\x7f", "text/é"]) {
    equal(new File([], "data", { type }).type, "", "invalid type");
  }
});

test("File inherits Blob and supports inherited reads", async () => {
  const file = new File(["abc"], "data.txt");
  equal(file instanceof File, true, "File instance");
  equal(file instanceof Blob, true, "Blob instance");
  equal(Object.getPrototypeOf(File.prototype), Blob.prototype,
        "Blob prototype inheritance");
  equal(await file.text(), "abc", "inherited text");
  checkBytes(await file.arrayBuffer(), [97, 98, 99]);
});

test("construction copies only the typed array subview", async () => {
  const source = new Uint8Array([99, 0, 128, 255, 88]);
  const file = new File([source.subarray(1, 4)], "bytes.bin");
  source.fill(42);
  equal(file.size, 3, "subview size");
  checkBytes(await file.arrayBuffer(), [0, 128, 255]);
});

test("DataView parts respect byte offsets and lengths", async () => {
  const source = new Uint8Array([90, 10, 20, 30, 80]);
  const view = new DataView(source.buffer, 1, 3);
  const file = new File([view], "view.bin");
  view.setUint8(0, 255);
  equal(file.size, 3, "DataView size");
  checkBytes(await file.arrayBuffer(), [10, 20, 30]);
});

test("mixed parts preserve UTF-8 bytes and construction order", async () => {
  const middle = new Blob([new Uint8Array([0])]);
  const file = new File(["Aé", middle, "🌍"], "unicode.txt");
  equal(file.size, 8, "UTF-8 size");
  equal(await file.text(), "Aé\0🌍", "decoded text");
  checkBytes(await file.arrayBuffer(), [65, 0xc3, 0xa9, 0, 0xf0, 0x9f, 0x8c, 0x8d]);
});

test("slices return Blobs with independent types and byte bounds", async () => {
  const file = new File(["éabcd"], "source.txt", {
    type: "text/plain",
    lastModified: 123
  });
  const part = file.slice(-5, -2, "APPLICATION/Octet-Stream");
  equal(part instanceof Blob, true, "slice Blob instance");
  equal(part instanceof File, false, "slice File instance");
  equal(part.type, "application/octet-stream", "slice type");
  equal(part.size, 3, "slice size");
  checkBytes(await part.arrayBuffer(), [0xa9, 97, 98]);
  equal(await file.slice(-2).text(), "cd", "omitted end");
  equal(file.slice().type, "", "default slice type");
  equal(file.slice(4, 2).size, 0, "reversed bounds");
  equal(file.slice(99).size, 0, "out-of-range start");
  equal(file.name, "source.txt", "original name");
  equal(file.type, "text/plain", "original type");
  equal(file.lastModified, 123, "original timestamp");
  equal(await file.text(), "éabcd", "original contents");
});

test("source buffers and returned buffers cannot mutate file contents", async () => {
  const source = new Uint8Array([97, 98, 99]);
  const file = new File([source.buffer], "immutable.bin");
  const part = file.slice(1);
  source.fill(0);
  const [first, second, text] = await Promise.all([
    file.arrayBuffer(), file.arrayBuffer(), file.text()
  ]);
  equal(text, "abc", "concurrent text");
  equal(first === second, false, "shared buffer identity");
  checkBytes(first, [97, 98, 99]);
  new Uint8Array(first).fill(255);
  checkBytes(second, [97, 98, 99]);
  checkBytes(await file.arrayBuffer(), [97, 98, 99]);
  equal(await file.text(), "abc", "text after mutation");
  equal(await part.text(), "bc", "slice after mutation");
});

// Keep the event loop alive if a read never settles.
const timeout = setTimeout(() => {
  throw new Error("FILE FAIL timed out waiting for reads");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`file done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("File compatibility checks failed");
});
