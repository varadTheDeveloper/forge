// node tests/manual/compression-interop.mjs path/to/forge.exe
// Compare Forge Compression Streams with Node's zlib in both directions.
// All inputs are deterministic public test data.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  gzipSync, gunzipSync, deflateSync, inflateSync, deflateRawSync, inflateRawSync,
} from "node:zlib";
import assert from "node:assert/strict";

if (!process.argv[2]) throw new Error("Pass the path to forge.exe");
const forge = resolve(process.argv[2]);
const formats = {
  gzip: [gzipSync, gunzipSync],
  deflate: [deflateSync, inflateSync],
  "deflate-raw": [deflateRawSync, inflateRawSync],
};
const vectors = [];
const messages = [];

function bytes(size, random) {
  const data = Buffer.alloc(size);
  let state = 0x12345678;
  for (let i = 0; i < size; ++i) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    data[i] = random ? state & 255 : 65 + (i % 7);
  }
  return data;
}

for (const format of Object.keys(formats)) {
  const [compress] = formats[format];
  for (const random of [false, true]) {
    for (const size of [0, 1, 32767, 32768, 32769, 65536, 131073]) {
      const data = bytes(size, random);
      const label = format + " " + (random ? "random" : "repetitive") + " bytes=" + size;
      messages.push(data);
      vectors.push({
        format, label, message: data.toString("hex"),
        compressed: compress(data).toString("hex"),
      });
    }
  }
}

// This function runs inside Forge with no filesystem grants.
async function check(cases) {
  const digits = "0123456789abcdef";

  function fromHex(hex) {
    const data = new Uint8Array(hex.length / 2);
    for (let i = 0; i < data.length; ++i) {
      data[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return data;
  }

  function toHex(data) {
    let hex = "";
    for (const byte of data) hex += digits[byte >>> 4] + digits[byte & 15];
    return hex;
  }

  async function transform(stream, data, offset) {
    const reader = stream.readable.getReader();
    const writer = stream.writable.getWriter();
    const sizes = [1, 2, 7, 255, 4096, 32767, 32768, 32769];

    async function write() {
      for (let start = 0; start < data.length;) {
        const end = Math.min(start + sizes[offset++ % sizes.length], data.length);
        await writer.write(data.subarray(start, end));
        start = end;
      }
      await writer.close();
    }

    async function read() {
      const chunks = [];
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return chunks.join("");
        chunks.push(toHex(value));
      }
    }

    const [, result] = await Promise.all([write(), read()]);
    return result;
  }

  for (let i = 0; i < cases.length; ++i) {
    const { format, label, message, compressed } = cases[i];
    const decoded = await transform(new DecompressionStream(format), fromHex(compressed), i);
    if (decoded !== message) throw new Error("Node to Forge " + label);
    const encoded = await transform(new CompressionStream(format), fromHex(message), i + 3);
    console.log(encoded);
  }
}

const directory = mkdtempSync(join(tmpdir(), "forge-compression-"));
try {
  const file = join(directory, "check.js");
  writeFileSync(file, "await (" + check.toString() + ")(" + JSON.stringify(vectors) + ");\n");
  const output = execFileSync(forge, [file], {
    encoding: "utf8", timeout: 60000, maxBuffer: 16 * 1024 * 1024,
  });
  const lines = output.trim().split(/\r?\n/);
  assert.equal(lines.length, vectors.length);
  for (let i = 0; i < vectors.length; ++i) {
    const { format, label } = vectors[i];
    const [, decompress] = formats[format];
    assert.match(lines[i], /^(?:[0-9a-f]{2})+$/, label);
    const decoded = decompress(Buffer.from(lines[i], "hex"));
    assert.deepEqual(decoded, messages[i], "Forge to Node " + label);
  }
  console.log(vectors.length + " bidirectional compression comparisons with Node passed");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
