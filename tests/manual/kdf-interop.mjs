// node tests/manual/kdf-interop.mjs path/to/forge.exe
// Compare Forge Web Crypto HKDF and PBKDF2 to Node's OpenSSL implementation.
// All inputs are deterministic public test data.
import { hkdfSync, pbkdf2Sync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

if (!process.argv[2]) throw new Error("Pass the path to forge.exe");
const forge = resolve(process.argv[2]);
const vectors = [];
function bytes(size, seed) {
  return Buffer.from(Array.from({ length: size }, (_, i) => (i * 197 + seed) & 255));
}

for (const hash of ["SHA-1", "SHA-256", "SHA-384", "SHA-512"]) {
  const digest = hash.toLowerCase().replace("-", "");
  const input = bytes(37, 17);
  for (const saltLength of [0, 23]) {
    const salt = bytes(saltLength, 47);
    for (const length of [1, 16, 20, 31, 32, 33, 48, 64, 65, 97]) {
      const common = {
        hash, length, input: input.toString("hex"), salt: salt.toString("hex"),
      };
      for (const infoLength of [0, 1, 19, 73]) {
        const info = bytes(infoLength, 83);
        const expected = Buffer.from(hkdfSync(digest, input, salt, info, length));
        vectors.push({
          ...common, name: "HKDF", info: info.toString("hex"),
          expected: expected.toString("hex"),
        });
      }
      for (const iterations of [1, 2, 7, 31]) {
        const expected = pbkdf2Sync(input, salt, iterations, length, digest);
        vectors.push({
          ...common, name: "PBKDF2", iterations,
          expected: expected.toString("hex"),
        });
      }
    }
  }
}

// This function runs inside Forge with no filesystem grants.
async function check(cases) {
  const subtle = crypto.subtle;
  for (const { name, hash, input, salt, info, iterations, length, expected } of cases) {
    const key = await subtle.importKey("raw", Uint8Array.fromHex(input), name,
                                       false, ["deriveBits"]);
    const algorithm = { name, hash, salt: Uint8Array.fromHex(salt) };
    if (name === "HKDF") {
      algorithm.info = Uint8Array.fromHex(info);
    } else {
      algorithm.iterations = iterations;
    }
    const label = name + " " + hash + " output bytes=" + length +
                  " salt bytes=" + algorithm.salt.length +
                  (name === "HKDF" ? " info bytes=" + algorithm.info.length
                                   : " iterations=" + iterations);
    const derived = await subtle.deriveBits(algorithm, key, length * 8);
    if (new Uint8Array(derived).toHex() !== expected) {
      throw new Error("deriveBits mismatch " + label);
    }
  }
  console.log("passed " + cases.length);
}

const directory = mkdtempSync(join(tmpdir(), "forge-kdf-"));
try {
  const file = join(directory, "check.js");
  writeFileSync(file, "await (" + check.toString() + ")(" + JSON.stringify(vectors) + ");\n");
  const output = execFileSync(forge, [file], { encoding: "utf8", timeout: 30000 });
  assert.equal(output.trim(), "passed " + vectors.length);
  console.log(vectors.length + " HKDF and PBKDF2 comparisons with Node passed");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
