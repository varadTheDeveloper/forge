// Phase 10.7: standalone Web Crypto AES-CTR compatibility checks.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`CTR FAIL ${name}: ${error}`);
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

async function rejects(promise, name) {
  try {
    await promise;
  } catch (error) {
    equal(error.name, name, "exception name");
    return;
  }
  throw new Error(`expected ${name}, operation succeeded`);
}

function hex(value) {
  return new Uint8Array(value.match(/../g).map(pair => parseInt(pair, 16)));
}

// NIST SP 800-38A, Appendix F.5, first two blocks.
const counter = hex("f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff");
const plaintext = hex("6bc1bee22e409f96e93d7e117393172a" +
                      "ae2d8a571e03ac9c9eb76fac45af8e51");
const key128 = "2b7e151628aed2a6abf7158809cf4f3c";
const key192 = "8e73b0f7da0e6452c810f32b809079e5" +
               "62f8ead2522c6b7b";
const key256 = "603deb1015ca71be2b73aef0857d7781" +
               "1f352c073b6108d72d9810a30914dff4";
const ciphertext128 = hex("874d6191b620e3261bef6864990db6ce" +
                          "9806f66b7970fdff8617187bb9fffdff");

function algorithm(length = 128, initial = counter) {
  return { name: "AES-CTR", counter: initial, length };
}

function importKey(raw = key128, usages = ["encrypt", "decrypt"]) {
  return crypto.subtle.importKey("raw", hex(raw), "AES-CTR", false, usages);
}

async function knownAnswer(raw, expected) {
  const key = await importKey(raw);
  equal(key.algorithm.name, "AES-CTR", "algorithm name");
  equal(key.algorithm.length, raw.length * 4, "key length");
  checkBytes(await crypto.subtle.encrypt(algorithm(), key, plaintext), expected);
  checkBytes(await crypto.subtle.decrypt(algorithm(), key, expected), plaintext);
}

test("NIST AES-128-CTR encryption and decryption", async () => {
  await knownAnswer(key128, ciphertext128);
});

test("NIST AES-192-CTR encryption and decryption", async () => {
  await knownAnswer(key192, hex("1abc932417521ca24f2b0459fe7e6e0b" +
                               "090339ec0aa6faefd5ccc2c6f4ce8e94"));
});

test("NIST AES-256-CTR encryption and decryption", async () => {
  await knownAnswer(key256, hex("601ec313775789a5b7a7f504bbf3d228" +
                               "f443e3ca4d62b59aca84e990cacaf5c5"));
});

test("empty messages produce empty buffers", async () => {
  const key = await importKey();
  const empty = new Uint8Array(0);
  checkBytes(await crypto.subtle.encrypt(algorithm(64), key, empty), []);
  checkBytes(await crypto.subtle.decrypt(algorithm(64), key, empty), []);
});

test("partial blocks match NIST ciphertext prefixes without padding", async () => {
  const key = await importKey();
  for (const size of [1, 15, 17, 31]) {
    const input = plaintext.subarray(0, size);
    const expected = ciphertext128.subarray(0, size);
    checkBytes(await crypto.subtle.encrypt(algorithm(32), key, input), expected);
    checkBytes(await crypto.subtle.decrypt(algorithm(32), key, expected), input);
  }
});

test("five-bit counter wraps while preserving the upper nonce bits", async () => {
  const key = await importKey();
  const initial = counter.slice();
  initial[15] = 0xbf;
  const expected = new Uint8Array(48);
  const block = new Uint8Array(16);
  // Independent single-block operations avoid relying on counter increments.
  for (const [index, last] of [0xbf, 0xa0, 0xa1].entries()) {
    const current = initial.slice();
    current[15] = last;
    const result = await crypto.subtle.encrypt(algorithm(128, current), key, block);
    expected.set(new Uint8Array(result), index * 16);
  }
  const input = new Uint8Array(48);
  const params = algorithm(5, initial);
  checkBytes(await crypto.subtle.encrypt(params, key, input), expected);
  checkBytes(await crypto.subtle.decrypt(params, key, expected), input);
  equal(initial[15], 0xbf, "original counter");
});

test("counter must contain exactly 16 bytes", async () => {
  const key = await importKey();
  for (const size of [0, 15, 17]) {
    const params = algorithm(64, new Uint8Array(size));
    await rejects(crypto.subtle.encrypt(params, key, plaintext), "OperationError");
    await rejects(crypto.subtle.decrypt(params, key, plaintext), "OperationError");
  }
});

test("counter bit length must be between 1 and 128", async () => {
  const key = await importKey();
  for (const length of [0, 129, 255]) {
    const params = algorithm(length);
    await rejects(crypto.subtle.encrypt(params, key, plaintext), "OperationError");
    await rejects(crypto.subtle.decrypt(params, key, plaintext), "OperationError");
  }
});

test("one-bit counter permits two blocks and rejects a third partial block", async () => {
  const key = await importKey();
  const params = algorithm(1);
  const encrypted = await crypto.subtle.encrypt(params, key, plaintext);
  equal(encrypted.byteLength, 32, "maximum message length");
  checkBytes(await crypto.subtle.decrypt(params, key, encrypted), plaintext);
  const oversized = new Uint8Array(33);
  await rejects(crypto.subtle.encrypt(params, key, oversized), "OperationError");
  await rejects(crypto.subtle.decrypt(params, key, oversized), "OperationError");
});

test("invalid raw key lengths and incompatible key usages are rejected", async () => {
  for (const size of [15, 17, 31]) {
    await rejects(importKey("00".repeat(size)), "DataError");
  }
  await rejects(importKey(key128, ["sign"]), "SyntaxError");
  const encryptOnly = await importKey(key128, ["encrypt"]);
  const decryptOnly = await importKey(key128, ["decrypt"]);
  await rejects(crypto.subtle.decrypt(algorithm(), encryptOnly, ciphertext128),
                "InvalidAccessError");
  await rejects(crypto.subtle.encrypt(algorithm(), decryptOnly, plaintext),
                "InvalidAccessError");
});

// Keep the event loop alive if a crypto operation never settles.
const timeout = setTimeout(() => {
  throw new Error("CTR FAIL timed out waiting for operations");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`ctr done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("AES-CTR compatibility checks failed");
});
