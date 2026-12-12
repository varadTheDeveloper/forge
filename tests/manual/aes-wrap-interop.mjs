// node tests/manual/aes-wrap-interop.mjs path/to/forge.exe
// Compare Forge and Node Web Crypto AES-KW (RFC 3394) and AES-GCM JWK wrapping.
// All inputs are deterministic public test data.
import { webcrypto } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

if (!process.argv[2]) throw new Error("Pass the path to forge.exe");
const forge = resolve(process.argv[2]);
const { subtle } = webcrypto;
const vectors = [];
const sizes = [128, 192, 256];
const usages = ["encrypt", "decrypt"];
const wrapUsages = ["wrapKey", "unwrapKey"];
const hex = data => Buffer.from(data).toString("hex");
const fromHex = data => Buffer.from(data, "hex");

function ivFor(index) {
  const iv = Buffer.alloc(12);
  iv.writeUInt32BE(index, 8);
  return iv;
}

for (const wrappingBits of sizes) {
  const kek = Buffer.from(Array.from({ length: wrappingBits / 8 }, (_, i) => i));
  const kw = await subtle.importKey("raw", kek, "AES-KW", false, wrapUsages);
  const gcm = await subtle.importKey("raw", kek, "AES-GCM", false, wrapUsages);
  for (const wrappedBits of sizes) {
    const raw = Buffer.from(Array.from({ length: wrappedBits / 8 }, (_, i) =>
      i < 16 ? i * 17 : i - 16));
    const key = await subtle.importKey("raw", raw, "AES-GCM", true, usages);
    const nodeIv = ivFor(vectors.length * 2);
    const forgeIv = ivFor(vectors.length * 2 + 1);
    const wrapped = await subtle.wrapKey("raw", key, kw, "AES-KW");
    const jwk = await subtle.wrapKey("jwk", key, gcm, { name: "AES-GCM", iv: nodeIv });
    vectors.push({
      label: wrappingBits + "/" + wrappedBits, kek: hex(kek), raw: hex(raw),
      wrapped: hex(wrapped), jwk: hex(jwk), nodeIv: hex(nodeIv), forgeIv: hex(forgeIv),
    });
  }
}

// This function runs inside Forge with no filesystem grants.
async function check(cases) {
  const subtle = crypto.subtle;
  const usages = ["encrypt", "decrypt"];
  const wrapUsages = ["wrapKey", "unwrapKey"];
  const hex = data => new Uint8Array(data).toHex();
  const results = [];
  for (const v of cases) {
    const kek = Uint8Array.fromHex(v.kek);
    const kw = await subtle.importKey("raw", kek, "AES-KW", false, wrapUsages);
    const gcm = await subtle.importKey("raw", kek, "AES-GCM", false, wrapUsages);
    const key = await subtle.importKey("raw", Uint8Array.fromHex(v.raw), "AES-GCM", true, usages);
    const wrapped = await subtle.wrapKey("raw", key, kw, "AES-KW");
    if (hex(wrapped) !== v.wrapped) throw new Error("AES-KW wrap " + v.label);
    const rawKey = await subtle.unwrapKey(
      "raw", Uint8Array.fromHex(v.wrapped), kw, "AES-KW", "AES-GCM", true, usages);
    if (hex(await subtle.exportKey("raw", rawKey)) !== v.raw)
      throw new Error("AES-KW unwrap " + v.label);
    const jwkKey = await subtle.unwrapKey(
      "jwk", Uint8Array.fromHex(v.jwk), gcm, { name: "AES-GCM", iv: Uint8Array.fromHex(v.nodeIv) },
      "AES-GCM", true, usages);
    if (hex(await subtle.exportKey("raw", jwkKey)) !== v.raw)
      throw new Error("AES-GCM JWK unwrap " + v.label);
    const jwk = await subtle.wrapKey(
      "jwk", key, gcm, { name: "AES-GCM", iv: Uint8Array.fromHex(v.forgeIv) });
    results.push({ wrapped: hex(wrapped), jwk: hex(jwk) });
  }
  console.log(JSON.stringify(results));
}

const directory = mkdtempSync(join(tmpdir(), "forge-aes-wrap-"));
try {
  const file = join(directory, "check.js");
  writeFileSync(file, "await (" + check.toString() + ")(" + JSON.stringify(vectors) + ");\n");
  const output = execFileSync(forge, [file], { encoding: "utf8", timeout: 30000 });
  const results = JSON.parse(output);
  assert.equal(results.length, vectors.length);
  for (const [i, v] of vectors.entries()) {
    const kek = fromHex(v.kek);
    const kw = await subtle.importKey("raw", kek, "AES-KW", false, wrapUsages);
    const gcm = await subtle.importKey("raw", kek, "AES-GCM", false, wrapUsages);
    const rawKey = await subtle.unwrapKey(
      "raw", fromHex(results[i].wrapped), kw, "AES-KW", "AES-GCM", true, usages);
    assert.equal(hex(await subtle.exportKey("raw", rawKey)), v.raw, "AES-KW unwrap " + v.label);
    const jwkKey = await subtle.unwrapKey(
      "jwk", fromHex(results[i].jwk), gcm, { name: "AES-GCM", iv: fromHex(v.forgeIv) },
      "AES-GCM", true, usages);
    assert.equal(hex(await subtle.exportKey("raw", jwkKey)), v.raw, "AES-GCM JWK unwrap " + v.label);
  }
  console.log(vectors.length + " AES-KW and AES-GCM JWK key-size combinations passed both ways");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
