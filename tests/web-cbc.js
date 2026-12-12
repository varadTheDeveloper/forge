// Phase 10.7: standalone Web Crypto AES-CBC checks. Run with node tests/web-crypto-aes-cbc.js.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`CBC FAIL ${name}: ${error}`);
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

function hex(text) {
  const bytes = new Uint8Array(text.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function rejects(promise, expected) {
  try {
    await promise;
  } catch (error) {
    equal(error.name, expected, "exception name");
    return;
  }
  throw new Error(`expected ${expected}, operation succeeded`);
}

function importKey(raw, algorithm = "AES-CBC") {
  return crypto.subtle.importKey("raw", raw, algorithm, true, ["encrypt", "decrypt"]);
}

const key128 = hex("000102030405060708090a0b0c0d0e0f");
const iv = hex("000102030405060708090a0b0c0d0e0f");
const cbc = { name: "AES-CBC", iv };
const message = hex("00112233445566778899aabbccddeeff1020304050");

for (const bits of [128, 192, 256]) {
  test(`${bits}-bit key import, export and round trip`, async () => {
    const raw = new Uint8Array(bits / 8);
    for (let i = 0; i < raw.length; i++) raw[i] = i;
    const key = await importKey(raw);
    equal(key.type, "secret", "key type");
    equal(key.algorithm.name, "AES-CBC", "algorithm name");
    equal(key.algorithm.length, bits, "key length");
    equal(key.extractable, true, "extractable");
    equal(key.usages.join(","), "encrypt,decrypt", "key usages");
    checkBytes(await crypto.subtle.exportKey("raw", key), raw);
    const ciphertext = await crypto.subtle.encrypt(cbc, key, message);
    equal(ciphertext.byteLength, 32, "padded ciphertext length");
    checkBytes(await crypto.subtle.decrypt(cbc, key, ciphertext), message);
  });
}

test("empty message receives a full PKCS#7 padding block", async () => {
  const key = await importKey(key128);
  const empty = new Uint8Array(0);
  const ciphertext = await crypto.subtle.encrypt(cbc, key, empty);
  equal(ciphertext.byteLength, 16, "empty ciphertext length");
  checkBytes(await crypto.subtle.decrypt(cbc, key, ciphertext), empty);
});

test("block-aligned messages receive an additional padding block", async () => {
  const key = await importKey(key128);
  for (const length of [16, 32, 48]) {
    const plaintext = new Uint8Array(length).fill(0x10);
    const ciphertext = await crypto.subtle.encrypt(cbc, key, plaintext);
    equal(ciphertext.byteLength, length + 16, "aligned ciphertext length");
    checkBytes(await crypto.subtle.decrypt(cbc, key, ciphertext), plaintext);
  }
});

test("partial blocks exercise every PKCS#7 padding length from 1 to 15", async () => {
  const key = await importKey(key128);
  for (let length = 1; length < 16; length++) {
    const plaintext = new Uint8Array(length).fill(16 - length);
    const ciphertext = await crypto.subtle.encrypt(cbc, key, plaintext);
    equal(ciphertext.byteLength, 16, "partial ciphertext length");
    checkBytes(await crypto.subtle.decrypt(cbc, key, ciphertext), plaintext);
  }
});

test("AES-128 known answer with exact PKCS#7 padding", async () => {
  // FIPS 197 AES-128 example. The IV makes the padded plaintext XOR IV
  // equal the published AES input 00112233445566778899aabbccddeeff.
  const key = await importKey(key128);
  const algorithm = {
    name: "AES-CBC",
    iv: hex("000000000000000000000000000000fe")
  };
  const plaintext = hex("00112233445566778899aabbccddee");
  const expected = hex("69c4e0d86a7b0430d8cdb78070b4c55a");
  checkBytes(await crypto.subtle.encrypt(algorithm, key, plaintext), expected);
  checkBytes(await crypto.subtle.decrypt(algorithm, key, expected), plaintext);
});

test("invalid IV lengths reject encryption and decryption", async () => {
  const key = await importKey(key128);
  const ciphertext = await crypto.subtle.encrypt(cbc, key, message);
  for (const length of [0, 1, 15, 17, 32]) {
    const algorithm = { name: "AES-CBC", iv: new Uint8Array(length) };
    await rejects(crypto.subtle.encrypt(algorithm, key, message), "OperationError");
    await rejects(crypto.subtle.decrypt(algorithm, key, ciphertext), "OperationError");
  }
});

test("AES-GCM keys reject AES-CBC operations", async () => {
  const wrongKey = await importKey(key128, "AES-GCM");
  const key = await importKey(key128);
  const ciphertext = await crypto.subtle.encrypt(cbc, key, message);
  await rejects(crypto.subtle.encrypt(cbc, wrongKey, message), "InvalidAccessError");
  await rejects(crypto.subtle.decrypt(cbc, wrongKey, ciphertext), "InvalidAccessError");
});

test("corrupted PKCS#7 padding rejects decryption", async () => {
  const key = await importKey(key128);
  const plaintext = new Uint8Array(16);
  const ciphertext = await crypto.subtle.encrypt(cbc, key, plaintext);
  equal(ciphertext.byteLength, 32, "ciphertext length");

  // Changing the preceding block deterministically changes the padding.
  const zeroLength = new Uint8Array(ciphertext.slice(0));
  zeroLength[15] ^= 0x10;
  await rejects(crypto.subtle.decrypt(cbc, key, zeroLength), "OperationError");

  const inconsistent = new Uint8Array(ciphertext.slice(0));
  inconsistent[14] ^= 0x01;
  await rejects(crypto.subtle.decrypt(cbc, key, inconsistent), "OperationError");

  checkBytes(await crypto.subtle.decrypt(cbc, key, ciphertext), plaintext);
});

const timeout = setTimeout(() => {
  throw new Error("CBC FAIL timed out waiting for crypto operations");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`cbc done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("AES-CBC compatibility checks failed");
});
