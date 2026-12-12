// Phase 10.6.1: standalone Web Crypto AES mode compatibility checks.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`MODES FAIL ${name}: ${error}`);
  }));
}

function equal(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

async function rejects(promise, expected, label) {
  try {
    await promise;
  } catch (error) {
    equal(error.name, expected, label);
    return;
  }
  throw new Error(`${label}: expected ${expected}, resolved instead`);
}

function checkBytes(buffer, expected) {
  equal(buffer instanceof ArrayBuffer, true, "ArrayBuffer result");
  const bytes = new Uint8Array(buffer);
  equal(bytes.length, expected.length, "byte length");
  expected.forEach((value, i) => equal(bytes[i], value, `byte ${i}`));
}

const subtle = crypto.subtle;
const modes = ["AES-CBC", "AES-CTR", "AES-GCM"];
const raw = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
const plain = new Uint8Array([1, 2, 3, 4, 5]);

function jwk(name) {
  return {
    kty: "oct", k: "AAECAwQFBgcICQoLDA0ODw", alg: `A128${name.slice(4)}`,
    ext: true, key_ops: ["encrypt", "decrypt"]
  };
}

function params(name) {
  if (name === "AES-CTR") return { name, counter: new Uint8Array(16), length: 64 };
  return { name, iv: new Uint8Array(name === "AES-GCM" ? 12 : 16) };
}

test("raw and JWK imports preserve algorithm and requested permissions", async () => {
  for (const name of modes) {
    for (const [format, data] of [["raw", raw], ["jwk", jwk(name)]]) {
      const key = await subtle.importKey(format, data, name, true, ["encrypt"]);
      equal(key.type, "secret", name);
      equal(key.algorithm.name, name, format);
      equal(key.algorithm.length, 128, name);
      equal(key.usages.join(","), "encrypt", name);
      checkBytes(await subtle.exportKey("raw", key), raw);
      const exported = await subtle.exportKey("jwk", key);
      equal(exported.alg, jwk(name).alg, name);
      equal(exported.key_ops.join(","), "encrypt", name);
      const ciphertext = await subtle.encrypt(params(name), key, plain);
      await rejects(subtle.decrypt(params(name), key, ciphertext), "InvalidAccessError", name);
    }
  }
});

test("imports reject unsupported usages and conflicting JWK permissions", async () => {
  for (const name of modes) {
    await rejects(subtle.importKey("raw", raw, name, true, ["sign"]), "SyntaxError", name);
    const restricted = { ...jwk(name), key_ops: ["decrypt"] };
    await rejects(subtle.importKey("jwk", restricted, name, true, ["encrypt"]), "DataError", name);
    const privateKey = { ...jwk(name), ext: false };
    await rejects(subtle.importKey("jwk", privateKey, name, true, ["encrypt"]), "DataError", name);
  }
});

test("JWK alg must match both AES mode and key length", async () => {
  for (const name of modes) {
    const other = modes.find(mode => mode !== name);
    for (const alg of [jwk(other).alg, `A256${name.slice(4)}`]) {
      const data = { ...jwk(name), alg };
      await rejects(subtle.importKey("jwk", data, name, true, ["encrypt"]), "DataError", alg);
    }
  }
});

test("nonextractable keys reject raw and JWK exports", async () => {
  for (const name of modes) {
    const key = await subtle.importKey("raw", raw, name, false, ["encrypt"]);
    equal(key.extractable, false, name);
    for (const format of ["raw", "jwk"]) {
      // Node 24 uses a legacy name for this case. Forge follows Web Crypto.
      const expected = typeof process !== "undefined" && process.versions?.node?.startsWith("24.")
        ? "InvalidAccessException" : "InvalidAccessError";
      await rejects(subtle.exportKey(format, key), expected, `${name} ${format}`);
    }
  }
});

test("mutating public algorithm metadata preserves internal AES mode", async () => {
  for (const name of modes) {
    const key = await subtle.importKey("raw", raw, name, true, ["encrypt", "decrypt"]);
    const other = modes.find(mode => mode !== name);
    key.algorithm.name = other;
    key.algorithm.length = 256;
    const ciphertext = await subtle.encrypt(params(name), key, plain);
    checkBytes(await subtle.decrypt(params(name), key, ciphertext), plain);
    await rejects(subtle.encrypt(params(other), key, plain), "InvalidAccessError", name);
  }
});

test("keys reject encryption and decryption with other AES modes", async () => {
  for (const name of modes) {
    const key = await subtle.importKey("raw", raw, name, false, ["encrypt", "decrypt"]);
    for (const other of modes.filter(mode => mode !== name)) {
      await rejects(subtle.encrypt(params(other), key, plain), "InvalidAccessError", other);
      await rejects(subtle.decrypt(params(other), key, raw), "InvalidAccessError", other);
    }
  }
});

test("raw imports snapshot only the supplied subview", async () => {
  for (const name of modes) {
    const source = new Uint8Array([99, ...raw, 88]);
    const imported = subtle.importKey("raw", source.subarray(1, 17), name, true, ["encrypt"]);
    source.fill(42);
    checkBytes(await subtle.exportKey("raw", await imported), raw);
  }
});

test("invalid AES key lengths are rejected", async () => {
  for (const name of modes) {
    for (const size of [0, 15, 17, 31, 33]) {
      const data = new Uint8Array(size);
      await rejects(subtle.importKey("raw", data, name, true, ["encrypt"]), "DataError", `${name} ${size}`);
    }
  }
});

test("generated and derived AES keys work across all supported sizes", async () => {
  const base = await subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  const kdf = { name: "HKDF", hash: "SHA-256", salt: raw, info: plain };
  for (const name of modes) {
    for (const length of [128, 192, 256]) {
      const algorithm = { name, length };
      const usages = ["encrypt", "decrypt"];
      const generated = await subtle.generateKey(algorithm, true, usages);
      const derived = await subtle.deriveKey(kdf, base, algorithm, true, usages);
      for (const key of [generated, derived]) {
        equal(key.algorithm.name, name, "mode");
        equal((await subtle.exportKey("raw", key)).byteLength, length / 8, name);
        const encrypted = await subtle.encrypt(params(name), key, plain);
        checkBytes(await subtle.decrypt(params(name), key, encrypted), plain);
      }
    }
  }
});

const timeout = setTimeout(() => {
  throw new Error("MODES FAIL timed out waiting for checks");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`modes done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("AES mode compatibility checks failed");
});
