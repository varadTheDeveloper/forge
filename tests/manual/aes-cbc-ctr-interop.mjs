// node tests/manual/aes-cbc-ctr-interop.mjs path/to/forge.exe
// Compare Forge Web Crypto AES-CBC and AES-CTR to Node's OpenSSL implementation.
// All inputs are deterministic public test data.
import { createCipheriv } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

if (!process.argv[2]) throw new Error("Pass the path to forge.exe");
const forge = resolve(process.argv[2]);
const vectors = [];
function bytes(size, salt) {
  return Buffer.from(Array.from({ length: size }, (_, i) => (i * 197 + salt) & 255));
}

for (const mode of ["CBC", "CTR"]) {
  for (const bits of [128, 192, 256]) {
    const key = bytes(bits / 8, mode === "CBC" ? 17 : 29);
    for (const format of ["raw", "jwk"]) {
      for (const length of [0, 1, 15, 16, 17, 31, 32, 33, 63, 64, 65, 4097]) {
        const message = bytes(length, 83);
        const iv = bytes(16, 47);
        iv.writeUInt32BE(vectors.length, 8);
        iv.writeUInt32BE(0xfffffffe, 12);
        const cipher = createCipheriv(`aes-${bits}-${mode.toLowerCase()}`, key, iv);
        const expected = Buffer.concat([cipher.update(message), cipher.final()]);
        vectors.push({
          mode, bits, format, k: key.toString("hex"), encoded: key.toString("base64url"),
          iv: iv.toString("hex"), message: message.toString("hex"),
          expected: expected.toString("hex"),
        });
      }
    }
  }
}

// This function runs inside Forge with no filesystem grants.
async function check(cases) {
  const subtle = crypto.subtle;
  for (const { mode, bits, format, k, encoded, iv, message, expected } of cases) {
    const name = "AES-" + mode;
    const usages = ["encrypt", "decrypt"];
    const jwk = {
      kty: "oct", k: encoded, alg: "A" + bits + mode, ext: true, key_ops: usages,
    };
    const input = format === "raw" ? Uint8Array.fromHex(k) : jwk;
    const key = await subtle.importKey(format, input, name, true, usages);
    const data = Uint8Array.fromHex(message);
    const label = name + " key bits=" + bits + " format=" + format +
                  " message bytes=" + data.length;
    if (key.type !== "secret" || !key.extractable ||
        key.algorithm.name !== name || key.algorithm.length !== bits) {
      throw new Error("key metadata " + label);
    }
    const raw = await subtle.exportKey("raw", key);
    if (new Uint8Array(raw).toHex() !== k) throw new Error("raw export " + label);
    const exported = await subtle.exportKey("jwk", key);
    if (exported.kty !== "oct" || exported.k !== encoded || exported.alg !== jwk.alg ||
        exported.ext !== true || !Array.isArray(exported.key_ops) ||
        exported.key_ops.length !== 2 || !usages.every(op => exported.key_ops.includes(op))) {
      throw new Error("JWK export " + label);
    }
    const algorithm = mode === "CBC"
      ? { name, iv: Uint8Array.fromHex(iv) }
      : { name, counter: Uint8Array.fromHex(iv), length: 128 };
    const encrypted = await subtle.encrypt(algorithm, key, data);
    if (new Uint8Array(encrypted).toHex() !== expected) throw new Error("encrypt " + label);
    const decrypted = await subtle.decrypt(algorithm, key, Uint8Array.fromHex(expected));
    if (new Uint8Array(decrypted).toHex() !== message) throw new Error("decrypt " + label);
  }
  console.log("passed " + cases.length);
}

const directory = mkdtempSync(join(tmpdir(), "forge-aes-cbc-ctr-"));
try {
  const file = join(directory, "check.js");
  writeFileSync(file, "await (" + check.toString() + ")(" + JSON.stringify(vectors) + ");\n");
  const output = execFileSync(forge, [file], { encoding: "utf8", timeout: 30000 });
  assert.equal(output.trim(), "passed " + vectors.length);
  console.log(vectors.length + " AES-CBC/AES-CTR comparisons with Node passed");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
