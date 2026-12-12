// Standalone Web Crypto KDF compatibility checks. Run with node tests/web-kdf.js.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`KDF FAIL ${name}: ${error}`);
  }));
}

function equal(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

function hex(value) {
  return Uint8Array.from(value.match(/../g), byte => parseInt(byte, 16));
}

function checkBytes(buffer, expected) {
  equal(buffer instanceof ArrayBuffer, true, "ArrayBuffer result");
  const bytes = new Uint8Array(buffer);
  equal(bytes.length, expected.length, "byte length");
  expected.forEach((value, i) => equal(bytes[i], value, `byte ${i}`));
}

async function rejects(action, expected, label) {
  try {
    await action();
  } catch (error) {
    equal(error.name, expected, label);
    return;
  }
  throw new Error(`${label}: expected ${expected}, got success`);
}

const subtle = crypto.subtle;
const password = new TextEncoder().encode("password");
const ikm = new Uint8Array(22).fill(0x0b);
const hkdf = {
  name: "HKDF",
  hash: "SHA-256",
  salt: hex("000102030405060708090a0b0c"),
  info: hex("f0f1f2f3f4f5f6f7f8f9")
};
const pbkdf2 = {
  name: "PBKDF2",
  hash: "SHA-1",
  salt: new TextEncoder().encode("salt"),
  iterations: 1
};
const aes = { name: "AES-GCM", length: 128 };
const hmac = { name: "HMAC", hash: "SHA-256", length: 256 };

function baseKey(params, usages = ["deriveBits"], extractable = false) {
  const raw = params.name === "HKDF" ? ikm : password;
  return subtle.importKey("raw", raw, params.name, extractable, usages);
}

test("HKDF SHA-256 RFC 5869 test case 1", async () => {
  const key = await baseKey(hkdf);
  checkBytes(await subtle.deriveBits(hkdf, key, 336), hex(
    "3cb25f25faacd57a90434f64d0362f2a" +
    "2d2d0a90cf1a5a4c5db02d56ecc4c5bf" +
    "34007208d5b887185865"
  ));
});

test("HKDF SHA-256 RFC 5869 test case 3 with empty salt and info", async () => {
  const key = await baseKey(hkdf);
  const params = { ...hkdf, salt: new Uint8Array(), info: new Uint8Array() };
  checkBytes(await subtle.deriveBits(params, key, 336), hex(
    "8da4e775a563c18f715f802a063c5a31" +
    "b8a11f5c5ee1879ec3454e5f3c738d2d" +
    "9d201395faa4b61a96c8"
  ));
});

test("PBKDF2 HMAC-SHA-1 RFC 6070 iterations 1 and 2", async () => {
  const key = await baseKey(pbkdf2);
  for (const [iterations, expected] of [
    [1, "0c60c80f961f0e71f3a9b524af6012062fe037a6"],
    [2, "ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957"]
  ]) {
    const params = { ...pbkdf2, iterations };
    checkBytes(await subtle.deriveBits(params, key, 160), hex(expected));
  }
});

test("PBKDF2 SHA-256 SHA-384 and SHA-512 known answers", async () => {
  const key = await baseKey(pbkdf2);
  for (const [hash, expected] of [
    ["SHA-256", "120fb6cffcf8b32c43e7225256c4f837"],
    ["SHA-384", "c0e14f06e49e32d73f9f52ddf1d0c5c7"],
    ["SHA-512", "867f70cf1ade02cff3752599a3a53dc4"]
  ]) {
    checkBytes(await subtle.deriveBits({ ...pbkdf2, hash }, key, 128), hex(expected));
  }
});

async function checkDerivedKey(params, target, usage) {
  const base = await baseKey(params, ["deriveBits", "deriveKey"]);
  const bits = await subtle.deriveBits(params, base, target.length);
  const key = await subtle.deriveKey(params, base, target, true, [usage]);
  equal(key.type, "secret", "derived key type");
  equal(key.algorithm.name, target.name, "derived algorithm");
  equal(key.algorithm.length, target.length, "derived key length");
  equal(key.extractable, true, "derived key extractability");
  equal(key.usages.join(","), usage, "derived key usages");
  if (target.hash) equal(key.algorithm.hash.name, target.hash, "HMAC hash");
  checkBytes(await subtle.exportKey("raw", key), new Uint8Array(bits));
}

test("HKDF deriveKey AES-GCM matches deriveBits for SHA-2 hashes", async () => {
  for (const hash of ["SHA-256", "SHA-384", "SHA-512"]) {
    await checkDerivedKey({ ...hkdf, hash }, aes, "encrypt");
  }
});

test("PBKDF2 deriveKey HMAC matches deriveBits for SHA-2 hashes", async () => {
  for (const hash of ["SHA-256", "SHA-384", "SHA-512"]) {
    await checkDerivedKey({ ...pbkdf2, hash, iterations: 2 }, hmac, "sign");
  }
});

test("base keys cannot be extractable or exported", async () => {
  for (const params of [hkdf, pbkdf2]) {
    await rejects(() => baseKey(params, ["deriveBits"], true),
                  "SyntaxError", `${params.name} extractable import`);
    const key = await baseKey(params);
    equal(key.extractable, false, "base key extractability");
    await rejects(() => subtle.exportKey("raw", key),
                  "NotSupportedError", `${params.name} export`);
  }
});

test("base keys reject unrelated usages", async () => {
  for (const params of [hkdf, pbkdf2]) {
    await rejects(() => baseKey(params, ["encrypt"]), "SyntaxError", params.name);
  }
});

test("deriveBits and deriveKey require their own usages", async () => {
  for (const params of [hkdf, pbkdf2]) {
    const bitsOnly = await baseKey(params);
    const keyOnly = await baseKey(params, ["deriveKey"]);
    await rejects(() => subtle.deriveBits(params, keyOnly, 128),
                  "InvalidAccessError", `${params.name} deriveBits`);
    await rejects(() => subtle.deriveKey(params, bitsOnly, aes, false, ["encrypt"]),
                  "InvalidAccessError", `${params.name} deriveKey`);
  }
});

test("deriveBits rejects non-byte-aligned lengths", async () => {
  for (const params of [hkdf, pbkdf2]) {
    const key = await baseKey(params);
    for (const length of [7, 129]) {
      await rejects(() => subtle.deriveBits(params, key, length),
                    "OperationError", `${params.name} length ${length}`);
    }
  }
});

test("both algorithms require salt", async () => {
  for (const params of [hkdf, pbkdf2]) {
    const key = await baseKey(params);
    const missing = { ...params };
    delete missing.salt;
    await rejects(() => subtle.deriveBits(missing, key, 128), "TypeError", params.name);
  }
});

test("PBKDF2 rejects zero iterations", async () => {
  const key = await baseKey(pbkdf2);
  await rejects(() => subtle.deriveBits({ ...pbkdf2, iterations: 0 }, key, 128),
                "OperationError", "zero iterations");
});

test("derivation snapshots input views and isolates concurrent calls", async () => {
  const material = new Uint8Array(24).fill(11);
  const key = await subtle.importKey("raw", material.subarray(1, 23), "HKDF", false, ["deriveBits"]);
  material.fill(0);
  const salt = new Uint8Array(hkdf.salt);
  const info = new Uint8Array(hkdf.info);
  const first = subtle.deriveBits({ ...hkdf, salt, info }, key, 336);
  salt.fill(0);
  info.fill(0);
  const second = subtle.deriveBits(hkdf, key, 336);
  const results = await Promise.all([first, second]);
  checkBytes(results[0], new Uint8Array(results[1]));
  equal(results[0] === results[1], false, "distinct outputs");
});

test("invalid HKDF length rejects before dispatch", async () => {
  const key = await baseKey(hkdf);
  await rejects(() => subtle.deriveBits(hkdf, key, (255 * 32 + 1) * 8), "OperationError", "HKDF limit");
});

const timeout = setTimeout(() => {
  throw new Error("KDF FAIL timed out waiting for derivations");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`kdf done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("KDF compatibility checks failed");
});
