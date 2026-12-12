// node tests/manual/aes-gcm-interop.mjs path/to/forge.exe
// Compare Forge Web Crypto AES-GCM to Node's OpenSSL implementation.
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

for (const bits of [128, 192, 256]) {
  const key = bytes(bits / 8, 17);
  for (const tagLength of [96, 104, 112, 120, 128]) {
    for (const length of [0, 1, 15, 16, 17, 31, 32, 33, 4097]) {
      const message = bytes(length, 83);
      for (const aadLength of [0, 19]) {
        const iv = bytes(12, 47);
        iv.writeUInt32BE(vectors.length, 8);
        const aad = bytes(aadLength, 113);
        const cipher = createCipheriv(`aes-${bits}-gcm`, key, iv, {
          authTagLength: tagLength / 8,
        });
        cipher.setAAD(aad);
        const expected = Buffer.concat([
          cipher.update(message), cipher.final(), cipher.getAuthTag(),
        ]);
        vectors.push({
          bits, tagLength, k: key.toString("hex"), iv: iv.toString("hex"),
          aad: aad.toString("hex"), message: message.toString("hex"),
          expected: expected.toString("hex"),
        });
      }
    }
  }
}

// This function runs inside Forge with no filesystem grants.
async function check(cases) {
  const subtle = crypto.subtle;
  for (const { bits, tagLength, k, iv, aad, message, expected } of cases) {
    const key = await subtle.importKey("raw", Uint8Array.fromHex(k), "AES-GCM",
                                       false, ["encrypt", "decrypt"]);
    const algorithm = {
      name: "AES-GCM", iv: Uint8Array.fromHex(iv),
      additionalData: Uint8Array.fromHex(aad), tagLength,
    };
    const data = Uint8Array.fromHex(message);
    const sealed = Uint8Array.fromHex(expected);
    const label = "AES-GCM key bits=" + bits + " tag bits=" + tagLength +
                  " message bytes=" + data.length + " AAD bytes=" + algorithm.additionalData.length;
    const encrypted = await subtle.encrypt(algorithm, key, data);
    if (new Uint8Array(encrypted).toHex() !== expected) throw new Error("encrypt " + label);
    const decrypted = await subtle.decrypt(algorithm, key, sealed);
    if (new Uint8Array(decrypted).toHex() !== message) throw new Error("decrypt " + label);
    sealed[sealed.length - 1] ^= 1;
    try {
      await subtle.decrypt(algorithm, key, sealed);
    } catch (error) {
      if (error.name !== "OperationError") throw error;
      continue;
    }
    throw new Error("accepted modified tag " + label);
  }
  console.log("passed " + cases.length);
}

const directory = mkdtempSync(join(tmpdir(), "forge-aes-gcm-"));
try {
  const file = join(directory, "check.js");
  writeFileSync(file, "await (" + check.toString() + ")(" + JSON.stringify(vectors) + ");\n");
  const output = execFileSync(forge, [file], { encoding: "utf8", timeout: 30000 });
  assert.equal(output.trim(), "passed " + vectors.length);
  console.log(vectors.length + " AES-GCM comparisons with Node passed");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
