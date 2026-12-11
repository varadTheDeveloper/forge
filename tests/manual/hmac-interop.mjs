// node tests/manual/hmac-interop.mjs path/to/forge.exe
// Compare Windows CNG to Node's OpenSSL implementation at SHA block and
// padding boundaries. All inputs are deterministic public test data.
import { createHmac } from "node:crypto";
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

for (const hash of ["SHA-1", "SHA-256", "SHA-384", "SHA-512"]) {
  const block = hash === "SHA-1" || hash === "SHA-256" ? 64 : 128;
  const padding = block === 64 ? 56 : 112;
  for (const size of [1, block - 1, block, block + 1, 2 * block + 3]) {
    const key = bytes(size, 17);
    for (const length of [0, 1, 2, padding - 1, padding, padding + 1,
                          block - 1, block, block + 1, 2 * block, 4097]) {
      const message = bytes(length, 83);
      vectors.push({
        hash, k: key.toString("base64url"), message: message.toString("hex"),
        expected: createHmac(hash.replace("-", ""), key).update(message).digest("hex"),
      });
    }
  }
}

// This function runs inside Forge with no filesystem grants.
async function check(cases) {
  const subtle = crypto.subtle;
  for (const { hash, k, message, expected } of cases) {
    const key = await subtle.importKey("jwk", { kty: "oct", k }, { name: "HMAC", hash },
                                       true, ["sign", "verify"]);
    const data = Uint8Array.fromHex(message);
    const tag = Uint8Array.fromHex(expected);
    const result = await subtle.sign("HMAC", key, data);
    const label = hash + " key bits=" + key.algorithm.length + " message bytes=" + data.length;
    if (new Uint8Array(result).toHex() !== expected) throw new Error("sign " + label);
    if (!await subtle.verify("HMAC", key, tag, data)) throw new Error("verify " + label);
    tag[tag.length - 1] ^= 1;
    if (await subtle.verify("HMAC", key, tag, data)) throw new Error("modified tag " + label);
    if ((await subtle.exportKey("jwk", key)).k !== k) throw new Error("export " + label);
  }
  console.log("passed " + cases.length);
}

const directory = mkdtempSync(join(tmpdir(), "forge-hmac-"));
try {
  const file = join(directory, "check.js");
  writeFileSync(file, "await (" + check.toString() + ")(" + JSON.stringify(vectors) + ");\n");
  const output = execFileSync(forge, [file], { encoding: "utf8", timeout: 30000 });
  assert.equal(output.trim(), "passed " + vectors.length);
  console.log(vectors.length + " HMAC comparisons with Node passed");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
