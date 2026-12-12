// Phase 10.6.1: standalone Web Crypto key wrapping compatibility checks.
"use strict";

const node24 = typeof process !== "undefined" && process.versions?.node?.startsWith("24.");
const accessError = node24 ? "InvalidAccessException" : "InvalidAccessError";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`WRAP FAIL ${name}: ${error}`);
  }));
}

function equal(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

function hex(value) {
  return Uint8Array.from(value.match(/../g), pair => parseInt(pair, 16));
}

function checkBytes(buffer, expected) {
  equal(buffer instanceof ArrayBuffer, true, "ArrayBuffer result");
  const bytes = new Uint8Array(buffer);
  equal(bytes.length, expected.length, "byte length");
  expected.forEach((value, i) => equal(bytes[i], value, `byte ${i}`));
}

async function rejects(name, body) {
  try {
    await body();
  } catch (error) {
    equal(error.name, name, "rejection name");
    return;
  }
  throw new Error(`expected ${name}`);
}

const subtle = globalThis.crypto.subtle;
const plain = hex("00112233445566778899aabbccddeeff");
const kek = hex("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
const kwUsages = ["wrapKey", "unwrapKey"];

// RFC 3394 sections 4.1, 4.2 and 4.3.
const vectors = [
  [128, "1fa68b0a8112b447aef34bd8fb5a7b829d3e862371d2cfe5"],
  [192, "96778b25ae6ca435f92b5b97c050aed2468ab8a17ad84e5d"],
  [256, "64e8c3f9ce0f5ba263e9777905818a2a93c8191e7d6e8ae7"]
];

function wrappingKey(bits = 128, usages = kwUsages) {
  return subtle.importKey("raw", kek.subarray(0, bits / 8), "AES-KW", false, usages);
}

function payload(extractable = true) {
  return subtle.importKey("raw", plain, "AES-GCM", extractable, ["encrypt", "decrypt"]);
}

function unwrap(bytes, key, extractable = true, usages = ["encrypt"]) {
  return subtle.unwrapKey("raw", bytes, key, "AES-KW", "AES-GCM", extractable, usages);
}

function checkKey(key, algorithm, bits, extractable, usages) {
  equal(key.type, "secret", "key type");
  equal(key.algorithm.name, algorithm, "algorithm");
  equal(key.algorithm.length, bits, "key length");
  equal(key.extractable, extractable, "extractable");
  equal(key.usages.join(","), usages.join(","), "key usages");
}

for (const [bits, ciphertext] of vectors) {
  test(`RFC 3394 AES-${bits}-KW wrap and unwrap`, async () => {
    const key = await wrappingKey(bits);
    checkKey(key, "AES-KW", bits, false, kwUsages);
    const expected = hex(ciphertext);
    const wrapped = await subtle.wrapKey("raw", await payload(), key, "AES-KW");
    checkBytes(wrapped, expected);
    const restored = await unwrap(expected, key);
    checkKey(restored, "AES-GCM", 128, true, ["encrypt"]);
    checkBytes(await subtle.exportKey("raw", restored), plain);
  });
}

test("AES-KW rejects corrupted integrity and ciphertext bytes", async () => {
  const key = await wrappingKey();
  for (const index of [0, 8, 23]) {
    const damaged = hex(vectors[0][1]);
    damaged[index] ^= 1;
    await rejects("OperationError", () => unwrap(damaged, key));
  }
});

test("AES-KW rejects malformed wrapped lengths", async () => {
  const key = await wrappingKey();
  for (const length of [0, 7, 8, 15, 16, 17, 23, 25]) {
    // Node 24 attempts to import an empty result for zero-length ciphertext.
    await rejects(node24 && length === 0 ? "DataError" : "OperationError",
                  () => unwrap(new Uint8Array(length), key));
  }
});

test("AES-KW rejects invalid wrapping key lengths and usages", async () => {
  for (const length of [15, 17, 23, 25, 31]) {
    await rejects("DataError", () =>
      subtle.importKey("raw", new Uint8Array(length), "AES-KW", false, kwUsages));
  }
  await rejects("SyntaxError", () => wrappingKey(128, ["encrypt"]));
  await rejects("SyntaxError", () => wrappingKey(128, ["decrypt"]));
});

test("AES-KW enforces wrapKey and unwrapKey permissions", async () => {
  const wrapOnly = await wrappingKey(128, ["wrapKey"]);
  const unwrapOnly = await wrappingKey(128, ["unwrapKey"]);
  const data = await payload();
  await rejects("InvalidAccessError", () =>
    subtle.wrapKey("raw", data, unwrapOnly, "AES-KW"));
  await rejects("InvalidAccessError", () => unwrap(hex(vectors[0][1]), wrapOnly));
});

test("AES-KW refuses to wrap a non-extractable key", async () => {
  const key = await wrappingKey();
  const data = await payload(false);
  await rejects(accessError, () =>
    subtle.wrapKey("raw", data, key, "AES-KW"));
});

test("AES-KW preserves requested export and usage restrictions", async () => {
  const key = await wrappingKey();
  const restored = await unwrap(hex(vectors[0][1]), key, false, ["decrypt"]);
  checkKey(restored, "AES-GCM", 128, false, ["decrypt"]);
  await rejects(accessError, () => subtle.exportKey("raw", restored));
  await rejects(accessError, () => subtle.exportKey("jwk", restored));
  await rejects("SyntaxError", () => unwrap(hex(vectors[0][1]), key, true, ["sign"]));
});

test("AES-KW round trip with generated keys", async () => {
  const key = await subtle.generateKey({ name: "AES-KW", length: 256 }, false, kwUsages);
  const data = await subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["decrypt"]);
  const wrapped = await subtle.wrapKey("raw", data, key, "AES-KW");
  equal(wrapped.byteLength, 40, "wrapped length");
  const restored = await unwrap(wrapped, key, true, ["decrypt"]);
  checkKey(restored, "AES-GCM", 256, true, ["decrypt"]);
  checkBytes(await subtle.exportKey("raw", restored), new Uint8Array(await subtle.exportKey("raw", data)));
});

for (const [format, nonce] of [["raw", 1], ["jwk", 2]]) {
  test(`AES-GCM ${format} wrapping round trip and authentication`, async () => {
    const key = await subtle.importKey("raw", kek, "AES-GCM", false, kwUsages);
    const iv = new Uint8Array(12);
    iv[11] = nonce;
    const algorithm = { name: "AES-GCM", iv, tagLength: 128 };
    const wrapped = await subtle.wrapKey(format, await payload(), key, algorithm);
    equal(wrapped instanceof ArrayBuffer, true, "wrapped buffer");
    if (format === "raw") equal(wrapped.byteLength, 32, "ciphertext and tag length");
    const restore = bytes =>
      subtle.unwrapKey(format, bytes, key, algorithm, "AES-GCM", true, ["decrypt"]);
    const restored = await restore(wrapped);
    checkKey(restored, "AES-GCM", 128, true, ["decrypt"]);
    checkBytes(await subtle.exportKey("raw", restored), plain);
    const damaged = new Uint8Array(wrapped.slice(0));
    damaged[damaged.length - 1] ^= 1;
    await rejects("OperationError", () => restore(damaged));
  });
}

test("AES-KW wraps a JWK and preserves its allowed operations", async () => {
  const key = await wrappingKey();
  const original = await subtle.importKey("raw", plain, "AES-GCM", true, ["encrypt"]);
  const wrapped = await subtle.wrapKey("jwk", original, key, "AES-KW");
  equal(wrapped.byteLength % 8, 0, "aligned JWK");
  const restored = await subtle.unwrapKey("jwk", wrapped, key, "AES-KW", "AES-GCM", true, ["encrypt"]);
  checkBytes(await subtle.exportKey("raw", restored), plain);
  await rejects("DataError", () =>
    subtle.unwrapKey("jwk", wrapped, key, "AES-KW", "AES-GCM", true, ["decrypt"]));
});

test("AES-KW derives a wrapping key and rejects direct encryption", async () => {
  const base = await subtle.importKey("raw", plain, "HKDF", false, ["deriveKey"]);
  const key = await subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: plain, info: plain },
    base, { name: "AES-KW", length: 256 }, true, kwUsages);
  const jwk = await subtle.exportKey("jwk", key);
  equal(jwk.alg, "A256KW", "algorithm");
  const imported = await subtle.importKey("jwk", jwk, "AES-KW", false, ["unwrapKey"]);
  const wrapped = await subtle.wrapKey("raw", await payload(), key, "AES-KW");
  checkBytes(await subtle.exportKey("raw", await unwrap(wrapped, imported)), plain);
  await rejects("NotSupportedError", () => subtle.encrypt("AES-KW", key, plain));
});

const timeout = setTimeout(() => {
  throw new Error("WRAP FAIL timed out waiting for operations");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`wrap done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("Key wrapping compatibility checks failed");
});
