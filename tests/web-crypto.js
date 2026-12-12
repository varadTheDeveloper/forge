// Phase 10.6: crypto (Web Cryptography API: getRandomValues, randomUUID,
// SubtleCrypto.digest) and QuotaExceededError (WebIDL).
//
// The checks follow the Web Platform Tests for these APIs (WebCryptoAPI/),
// transcribed by hand under the WPT subtest names so
// tests/wpt/coverage.json can map each one (decision D29). WPT's generated
// families (one subtest per typed array type, or per digest vector) run in
// one check per family, which names each failing case by its WPT name.
// Forge's own checks follow at the end. Cases transcribed from WPT, and the
// digest vectors, are under WPT's 3-Clause BSD License
// (tests/wpt/LICENSE.md).
//
// Phase 10.6.1 adds HMAC generation, import, export, signing and verification.
// The remaining algorithms still reject with NotSupportedError.
//
// Every failure prints a line starting with "CRYPTO FAIL"; the last line is
// "crypto done: <checks> checks, <failures> failed".

"use strict";

let checks = 0;
let failures = 0;
const pending = [];

function fail(name, e) {
  failures++;
  console.log(`CRYPTO FAIL ${name}: ${e && e.message ? e.message : String(e)}`);
}

function test(name, body) {
  checks++;
  try {
    body();
  } catch (e) {
    fail(name, e);
  }
}

function promise_test(name, body, ms = 5000) {
  checks++;
  pending.push(new Promise((resolve) => {
    let finished = false;
    const finish = (error) => {
      if (!finished) {
        finished = true;
        clearTimeout(timeout);
        if (error !== undefined) {
          fail(name, error);
        }
        resolve();
      }
    };
    const timeout = setTimeout(() => finish(new Error("timed out")), ms);
    Promise.resolve().then(body).then(() => finish(undefined), (e) => finish(e || new Error("rejected")));
  }));
}

// The testharness.js assertions the transcribed cases use.
function show(value) {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

function assert_equals(actual, expected, what = "") {
  if (!Object.is(actual, expected)) {
    throw new Error(`${what} got ${show(actual)}, expected ${show(expected)}`);
  }
}

function assert_true(value, what = "") {
  assert_equals(value, true, what);
}

function assert_false(value, what = "") {
  assert_equals(value, false, what);
}

function assert_unreached(what = "") {
  throw new Error(`reached unreachable code: ${what}`);
}

function assert_throws_js(type, body, what = "") {
  try {
    body();
  } catch (e) {
    if (!(e instanceof type)) {
      throw new Error(`${what} threw ${e && e.name} (${e && e.message}) instead of ${type.name}`);
    }
    return e;
  }
  throw new Error(`${what} did not throw`);
}

function assert_throws_dom(name, body, what = "") {
  try {
    body();
  } catch (e) {
    if (!(e instanceof DOMException) || e.name !== name) {
      throw new Error(`${what} threw ${e && e.name} (${e && e.message}) instead of ${name}`);
    }
    return e;
  }
  throw new Error(`${what} did not throw`);
}

// testharness.js's assert_throws_quotaexceedederror(func, requested, quota).
function assert_throws_quotaexceedederror(func, requested, quota, what = "") {
  try {
    func();
  } catch (e) {
    const required = { code: 22, name: "QuotaExceededError", requested, quota };
    for (const [prop, expected] of Object.entries(required)) {
      if (!(prop in e && e[prop] == expected)) {
        throw new Error(`${what}: property ${prop} is ${show(e[prop])}, expected ${show(expected)}`);
      }
    }
    if (e.constructor !== QuotaExceededError) {
      throw new Error(`${what}: an exception from the wrong global`);
    }
    return;
  }
  throw new Error(`${what} did not throw`);
}

// Rejects with an error whose name is `name` (a DOMException, or TypeError).
async function rejectsWith(name, promise, what) {
  assert_true(promise instanceof Promise, `${what}: returns a promise`);
  try {
    await promise;
  } catch (e) {
    assert_equals(e && e.name, name, `${what}: rejected with`);
    if (name !== "TypeError") {
      assert_true(e instanceof DOMException, `${what}: a DOMException`);
    }
    return;
  }
  throw new Error(`${what}: resolved`);
}

// WebCryptoAPI/util/helpers.js
function equalBuffers(a, b) {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  const aBytes = new Uint8Array(a);
  const bBytes = new Uint8Array(b);
  for (let i = 0; i < a.byteLength; i++) {
    if (aBytes[i] !== bBytes[i]) {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------
// WebCryptoAPI/getRandomValues.any.js
// ---------------------------------------------------------------------

test("Float16 arrays", () => {
  assert_throws_dom("TypeMismatchError", () => {
    self.crypto.getRandomValues(new Float16Array(6));
  }, "Float16Array");
  assert_throws_dom("TypeMismatchError", () => {
    const len = 65536 / Float16Array.BYTES_PER_ELEMENT + 1;
    self.crypto.getRandomValues(new Float16Array(len));
  }, "Float16Array (too long)");
});

test("Float arrays", () => {
  assert_throws_dom("TypeMismatchError", () => {
    self.crypto.getRandomValues(new Float32Array(6));
  }, "Float32Array");
  assert_throws_dom("TypeMismatchError", () => {
    self.crypto.getRandomValues(new Float64Array(6));
  }, "Float64Array");
  assert_throws_dom("TypeMismatchError", () => {
    const len = 65536 / Float32Array.BYTES_PER_ELEMENT + 1;
    self.crypto.getRandomValues(new Float32Array(len));
  }, "Float32Array (too long)");
  assert_throws_dom("TypeMismatchError", () => {
    const len = 65536 / Float64Array.BYTES_PER_ELEMENT + 1;
    self.crypto.getRandomValues(new Float64Array(len));
  }, "Float64Array (too long)");
});

test("DataView", () => {
  assert_throws_dom("TypeMismatchError", () => {
    self.crypto.getRandomValues(new DataView(new ArrayBuffer(6)));
  }, "DataView");
  assert_throws_dom("TypeMismatchError", () => {
    self.crypto.getRandomValues(new DataView(new ArrayBuffer(65536 + 1)));
  }, "DataView (too long)");
});

const arrays = [
  "Int8Array", "Int16Array", "Int32Array", "BigInt64Array", "Uint8Array", "Uint8ClampedArray",
  "Uint16Array", "Uint32Array", "BigUint64Array",
];

// One check per family; a failure names the WPT subtest.
function family(name, subtestName, body) {
  test(name, () => {
    const failed = [];
    for (const array of arrays) {
      try {
        body(globalThis[array], array);
      } catch (e) {
        failed.push(`${subtestName(array)}: ${e && e.message ? e.message : String(e)}`);
      }
    }
    if (failed.length > 0) {
      throw new Error(failed.join("; "));
    }
  });
}

family("Integer array: (every integer array type)", (array) => `Integer array: ${array}`, (ctor, array) => {
  assert_equals(self.crypto.getRandomValues(new ctor(8)).constructor, ctor, `crypto.getRandomValues(new ${array}(8))`);
});

family("Large length: (every integer array type)", (array) => `Large length: ${array}`, (ctor) => {
  const maxlength = 65536 / ctor.BYTES_PER_ELEMENT;
  assert_throws_quotaexceedederror(() => {
    self.crypto.getRandomValues(new ctor(maxlength + 1));
  }, null, null, "crypto.getRandomValues length over 65536");
});

family("Null arrays: (every integer array type)", (array) => `Null arrays: ${array}`, (ctor) => {
  assert_true(self.crypto.getRandomValues(new ctor(0)).length === 0);
});

family("Subclass of (every integer array type)", (array) => `Subclass of ${array}`, (ctor) => {
  class Buffer extends ctor {}
  self.crypto.getRandomValues(new Buffer(256));
});

// ---------------------------------------------------------------------
// WebCryptoAPI/randomUUID.https.any.js (Forge is a secure context)
// ---------------------------------------------------------------------

{
  const iterations = 256;
  const uuids = new Set();

  function randomUUID() {
    const uuid = self.crypto.randomUUID();
    if (uuids.has(uuid)) {
      throw new Error(`uuid collision ${uuid}`);
    }
    uuids.add(uuid);
    return uuid;
  }

  test("namespace format", () => {
    const UUIDRegex = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
    for (let i = 0; i < iterations; i++) {
      assert_true(UUIDRegex.test(randomUUID()));
    }
  });

  test("version set", () => {
    for (let i = 0; i < iterations; i++) {
      let value = parseInt(randomUUID().split("-")[2].slice(0, 2), 16);
      value &= 0b11110000;
      assert_true(value === 0b01000000);
    }
  });

  test("variant set", () => {
    for (let i = 0; i < iterations; i++) {
      let value = parseInt(randomUUID().split("-")[3].slice(0, 2), 16);
      value &= 0b11000000;
      assert_true(value === 0b10000000);
    }
  });
}

// ---------------------------------------------------------------------
// WebCryptoAPI/digest/digest.https.any.js (with digest.js and
// digest_test_data.js)
// ---------------------------------------------------------------------

function getDigestSourceData(includeLong) {
  const sourceData = {
    empty: new Uint8Array(0),
    short: new Uint8Array([
      21, 110, 234, 124, 193, 76, 86, 203, 148, 219, 3, 10, 74, 157, 149, 255,
    ]),
    medium: new Uint8Array([
      182, 200, 249, 223, 100, 140, 208, 136, 183, 15, 56, 231, 65, 151, 177,
      140, 184, 30, 30, 67, 80, 213, 11, 204, 184, 251, 90, 115, 121, 200, 123,
      178, 227, 214, 237, 84, 97, 237, 30, 159, 54, 243, 64, 163, 150, 42, 68,
      107, 129, 91, 121, 75, 75, 212, 58, 68, 3, 80, 32, 119, 178, 37, 108,
      200, 7, 131, 127, 58, 172, 209, 24, 235, 75, 156, 43, 174, 184, 151, 6,
      134, 37, 171, 172, 161, 147,
    ]),
  };

  if (includeLong) {
    sourceData.long = new Uint8Array(1024 * sourceData.medium.byteLength);
    for (let i = 0; i < 1024; i++) {
      sourceData.long.set(sourceData.medium, i * sourceData.medium.byteLength);
    }
  }

  return sourceData;
}

const subtle = crypto.subtle;
const sourceData = getDigestSourceData(true);
const digestedData = {
  "sha-1": {
    empty: new Uint8Array([218, 57, 163, 238, 94, 107, 75, 13, 50, 85, 191, 239, 149, 96, 24, 144, 175, 216, 7, 9]),
    short: new Uint8Array([201, 19, 24, 205, 242, 57, 106, 1, 94, 63, 78, 106, 134, 160, 186, 101, 184, 99, 89, 68]),
    medium: new Uint8Array([229, 65, 6, 8, 112, 235, 22, 191, 51, 182, 142, 81, 245, 19, 82, 104, 147, 152, 103, 41]),
    long: new Uint8Array([48, 152, 181, 0, 55, 236, 208, 46, 189, 101, 118, 83, 178, 191, 160, 30, 238, 39, 162, 234])
  },
  "sha-256": {
    empty: new Uint8Array([227, 176, 196, 66, 152, 252, 28, 20, 154, 251, 244, 200, 153, 111, 185, 36, 39, 174, 65, 228, 100, 155, 147, 76, 164, 149, 153, 27, 120, 82, 184, 85]),
    short: new Uint8Array([162, 131, 17, 134, 152, 71, 146, 199, 211, 45, 89, 200, 151, 64, 104, 127, 25, 173, 220, 27, 149, 158, 113, 161, 204, 83, 138, 59, 126, 216, 67, 242]),
    medium: new Uint8Array([83, 83, 103, 135, 126, 240, 20, 215, 252, 113, 126, 92, 183, 132, 62, 89, 182, 26, 238, 98, 199, 2, 156, 236, 126, 198, 193, 47, 217, 36, 224, 228]),
    long: new Uint8Array([20, 205, 234, 157, 199, 95, 90, 98, 116, 217, 252, 30, 100, 0, 153, 18, 241, 220, 211, 6, 180, 143, 232, 233, 207, 18, 45, 230, 113, 87, 23, 129])
  },
  "sha-384": {
    empty: new Uint8Array([56, 176, 96, 167, 81, 172, 150, 56, 76, 217, 50, 126, 177, 177, 227, 106, 33, 253, 183, 17, 20, 190, 7, 67, 76, 12, 199, 191, 99, 246, 225, 218, 39, 78, 222, 191, 231, 111, 101, 251, 213, 26, 210, 241, 72, 152, 185, 91]),
    short: new Uint8Array([107, 245, 234, 101, 36, 209, 205, 220, 67, 247, 207, 59, 86, 238, 5, 146, 39, 64, 74, 47, 83, 143, 2, 42, 61, 183, 68, 122, 120, 44, 6, 193, 237, 5, 232, 171, 79, 94, 220, 23, 243, 113, 20, 64, 223, 233, 119, 49]),
    medium: new Uint8Array([203, 194, 197, 136, 254, 91, 37, 249, 22, 218, 40, 180, 228, 122, 72, 74, 230, 252, 31, 228, 144, 45, 213, 201, 147, 154, 107, 253, 3, 74, 179, 180, 139, 57, 8, 116, 54, 1, 31, 106, 153, 135, 157, 39, 149, 64, 233, 119]),
    long: new Uint8Array([73, 244, 253, 179, 152, 25, 104, 249, 125, 87, 55, 15, 133, 52, 80, 103, 205, 82, 150, 169, 125, 209, 161, 142, 6, 145, 30, 117, 110, 150, 8, 73, 37, 41, 135, 14, 26, 209, 48, 153, 141, 87, 203, 251, 183, 193, 208, 158])
  },
  "sha-512": {
    empty: new Uint8Array([207, 131, 225, 53, 126, 239, 184, 189, 241, 84, 40, 80, 214, 109, 128, 7, 214, 32, 228, 5, 11, 87, 21, 220, 131, 244, 169, 33, 211, 108, 233, 206, 71, 208, 209, 60, 93, 133, 242, 176, 255, 131, 24, 210, 135, 126, 236, 47, 99, 185, 49, 189, 71, 65, 122, 129, 165, 56, 50, 122, 249, 39, 218, 62]),
    short: new Uint8Array([55, 82, 72, 190, 95, 243, 75, 231, 76, 171, 79, 241, 195, 188, 141, 198, 139, 213, 248, 223, 244, 2, 62, 152, 248, 123, 134, 92, 255, 44, 114, 66, 146, 223, 24, 148, 67, 166, 79, 244, 19, 74, 101, 205, 70, 53, 185, 212, 245, 220, 13, 63, 182, 117, 40, 0, 42, 99, 172, 242, 108, 157, 165, 117]),
    medium: new Uint8Array([185, 16, 159, 131, 158, 142, 164, 60, 137, 15, 41, 60, 225, 29, 198, 226, 121, 141, 30, 36, 49, 241, 228, 185, 25, 227, 178, 12, 79, 54, 48, 59, 163, 156, 145, 109, 179, 6, 196, 90, 59, 101, 118, 31, 245, 190, 133, 50, 142, 234, 244, 44, 56, 48, 241, 217, 94, 122, 65, 22, 91, 125, 45, 54]),
    long: new Uint8Array([75, 2, 202, 246, 80, 39, 96, 48, 234, 86, 23, 229, 151, 197, 213, 63, 217, 218, 166, 139, 120, 191, 230, 11, 34, 170, 184, 211, 106, 76, 42, 58, 255, 219, 113, 35, 79, 73, 39, 103, 55, 197, 117, 221, 247, 77, 20, 5, 76, 189, 111, 219, 152, 253, 13, 220, 188, 180, 111, 145, 173, 118, 182, 238])
  },
};

// Every combination of hash with source data size, as WPT's getVectors:
// hash name in upper, lower and mixed case; mutations for the upper case.
function getVectors(size) {
  const vectors = [];
  Object.keys(digestedData).forEach(function (alg) {
    const upCase = alg.toUpperCase();
    const downCase = alg.toLowerCase();
    const mixedCase = upCase.slice(0, 1) + downCase.slice(1);
    const expected = digestedData[alg][size];
    vectors.push({
      algorithm: { name: upCase },
      expected: expected,
      emptyExpected: digestedData[alg].empty,
      label: upCase + " with " + size + " source data",
      mutations: true,
    });
    vectors.push({ algorithm: { name: downCase }, expected: expected, label: downCase + " with " + size + " source data" });
    vectors.push({ algorithm: { name: mixedCase }, expected: expected, label: mixedCase + " with " + size + " source data" });
  });
  return vectors;
}

function algorithmName(algorithm) {
  return typeof algorithm === "string" ? algorithm : algorithm.name;
}

function withNameGetter(algorithm, getter) {
  const result = typeof algorithm === "string" ? {} : { ...algorithm };
  Object.defineProperty(result, "name", { enumerable: true, get: getter });
  return result;
}

// One check per family of digest.js: `run(vector, size)` returns the
// promise of one WPT subtest (named `label(vector)`), or undefined to skip.
function digestFamily(name, suffix, run) {
  promise_test(name, async () => {
    const runs = [];
    Object.keys(sourceData).forEach(function (size) {
      getVectors(size).forEach(function (vector) {
        const promise = run(vector, size);
        if (promise !== undefined) {
          runs.push(promise.then(() => null, (e) => `${vector.label}${suffix}: ${e && e.message ? e.message : String(e)}`));
        }
      });
    });
    const failed = (await Promise.all(runs)).filter((x) => x !== null);
    if (failed.length > 0) {
      throw new Error(failed.join("; "));
    }
  });
}

function mutating(vector, size) {
  return vector.mutations && sourceData[size].length !== 0;
}

digestFamily("<name> with <size> source data (every vector)", "", (vector, size) =>
  subtle.digest(vector.algorithm, sourceData[size]).then(function (result) {
    assert_true(equalBuffers(result, vector.expected), "digest matches expected");
  }));

digestFamily("<NAME> with <size> source data and altered buffer during call (every vector)",
             " and altered buffer during call", (vector, size) => {
  if (!mutating(vector, size)) {
    return undefined;
  }
  const buffer = new Uint8Array(sourceData[size]);
  buffer[0] = ~buffer[0];
  const algorithm = withNameGetter(vector.algorithm, function () {
    buffer[0] = sourceData[size][0];
    return algorithmName(vector.algorithm);
  });
  return subtle.digest(algorithm, buffer).then(function (result) {
    assert_true(equalBuffers(result, vector.expected), "digest matches expected");
  });
});

digestFamily("<NAME> with <size> source data and altered buffer after call (every vector)",
             " and altered buffer after call", (vector, size) => {
  if (!mutating(vector, size)) {
    return undefined;
  }
  const buffer = new Uint8Array(sourceData[size]);
  const promise = subtle.digest(vector.algorithm, buffer).then(function (result) {
    assert_true(equalBuffers(result, vector.expected), "digest matches expected");
  });
  buffer[0] = ~buffer[0];
  return promise;
});

digestFamily("<NAME> with <size> source data and transferred buffer during call (every vector)",
             " and transferred buffer during call", (vector, size) => {
  if (!mutating(vector, size)) {
    return undefined;
  }
  const buffer = new Uint8Array(sourceData[size]);
  const algorithm = withNameGetter(vector.algorithm, function () {
    if (!buffer.buffer.detached) {
      buffer.buffer.transfer();
    }
    return algorithmName(vector.algorithm);
  });
  return subtle.digest(algorithm, buffer).then(function (result) {
    assert_true(equalBuffers(result, vector.emptyExpected), "digest on transferred buffer should match result for empty buffer");
  });
});

digestFamily("<NAME> with <size> source data and transferred buffer after call (every vector)",
             " and transferred buffer after call", (vector, size) => {
  if (!mutating(vector, size)) {
    return undefined;
  }
  const buffer = new Uint8Array(sourceData[size]);
  const promise = subtle.digest(vector.algorithm, buffer).then(function (result) {
    assert_true(equalBuffers(result, vector.expected), "digest matches expected");
  });
  buffer.buffer.transfer();
  return promise;
});

promise_test("<bad name> with <size> (every bad name and size)", async () => {
  const badNames = ["AES-GCM", "RSA-OAEP", "PBKDF2", "AES-KW"];
  for (const size of Object.keys(sourceData)) {
    for (const badName of badNames) {
      await subtle.digest({ name: badName }, sourceData[size]).then(function (result) {
        assert_unreached(`digest() should not have worked for ${badName}:${size}`);
      }, function (err) {
        assert_equals(err.name, "NotSupportedError", `${badName} with ${size}: Bad algorithm name should cause NotSupportedError`);
      });
    }
  }
});

promise_test("empty algorithm object with <size> (every size)", async () => {
  for (const size of Object.keys(sourceData)) {
    await subtle.digest({}, sourceData[size]).then(function (result) {
      assert_unreached("digest() with missing algorithm name should have thrown a TypeError");
    }, function (err) {
      assert_equals(err.name, "TypeError", `empty algorithm object with ${size}: Missing algorithm name should cause TypeError`);
    });
  }
});

// ---------------------------------------------------------------------
// Forge's own checks
// ---------------------------------------------------------------------

test("interface shapes", () => {
  for (const name of ["Crypto", "SubtleCrypto", "CryptoKey", "QuotaExceededError"]) {
    const desc = Object.getOwnPropertyDescriptor(globalThis, name);
    assert_true(desc.writable && desc.configurable && !desc.enumerable, `${name} global property`);
    assert_equals(Object.prototype.toString.call(globalThis[name].prototype), `[object ${name}]`, name);
  }
  const desc = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  assert_true(desc.enumerable && desc.configurable && typeof desc.get === "function", "crypto global attribute");
  assert_equals(desc.set, undefined, "crypto is read-only");
  assert_equals(desc.get.call(undefined), crypto, "the getter with no this");
  assert_throws_js(TypeError, () => desc.get.call({}), "the getter on another object");
  assert_equals(crypto, crypto, "[SameObject]");
  assert_equals(crypto.subtle, crypto.subtle, "subtle is [SameObject]");
  assert_true(Object.isFrozen(crypto) && Object.isFrozen(crypto.subtle), "frozen, like navigator");
  assert_true(crypto instanceof Crypto && crypto.subtle instanceof SubtleCrypto, "instances");
  for (const name of ["getRandomValues", "randomUUID"]) {
    assert_true(Object.getOwnPropertyDescriptor(Crypto.prototype, name).enumerable, name);
  }
  for (const [name, length] of [["encrypt", 3], ["decrypt", 3], ["sign", 3], ["verify", 4], ["digest", 2],
                                ["generateKey", 3], ["deriveKey", 5], ["deriveBits", 2], ["importKey", 5],
                                ["exportKey", 2], ["wrapKey", 4], ["unwrapKey", 7]]) {
    const method = SubtleCrypto.prototype[name];
    assert_true(Object.getOwnPropertyDescriptor(SubtleCrypto.prototype, name).enumerable, name);
    assert_equals(method.length, length, `${name}.length`);
  }
  for (const name of ["type", "extractable", "algorithm", "usages"]) {
    assert_equals(typeof Object.getOwnPropertyDescriptor(CryptoKey.prototype, name).get, "function", name);
  }
  assert_equals(Object.getPrototypeOf(QuotaExceededError), DOMException, "QuotaExceededError's constructor");
  assert_equals(Object.getPrototypeOf(QuotaExceededError.prototype), DOMException.prototype, "QuotaExceededError");
  assert_throws_js(TypeError, () => { globalThis.crypto = 1; }, "assigning in strict code");
  assert_true(crypto instanceof Crypto, "crypto is unchanged");
});

test("illegal constructors and brand checks", () => {
  assert_throws_js(TypeError, () => new Crypto(), "Crypto");
  assert_throws_js(TypeError, () => new SubtleCrypto(), "SubtleCrypto");
  assert_throws_js(TypeError, () => new CryptoKey(), "CryptoKey");
  assert_throws_js(TypeError, () => Crypto.prototype.getRandomValues.call({}, new Uint8Array(1)), "getRandomValues");
  assert_throws_js(TypeError, () => Crypto.prototype.randomUUID.call({}), "randomUUID");
  const subtleGetter = Object.getOwnPropertyDescriptor(Crypto.prototype, "subtle").get;
  assert_throws_js(TypeError, () => subtleGetter.call({}), "subtle");
  const type = Object.getOwnPropertyDescriptor(CryptoKey.prototype, "type").get;
  assert_throws_js(TypeError, () => type.call({}), "CryptoKey type");
});

test("getRandomValues details", () => {
  assert_throws_js(TypeError, () => crypto.getRandomValues(), "no argument");
  assert_throws_js(TypeError, () => crypto.getRandomValues([1, 2]), "an array");
  assert_throws_js(TypeError, () => crypto.getRandomValues(new ArrayBuffer(4)), "an ArrayBuffer");
  assert_throws_js(TypeError, () => crypto.getRandomValues(null), "null");
  const max = new Uint8Array(65536);
  assert_equals(crypto.getRandomValues(max), max, "exactly 65536 bytes is allowed, and the same array returns");
  assert_true(max.some((b) => b !== 0), "the bytes were filled");
  const whole = new Uint8Array(32);
  crypto.getRandomValues(whole.subarray(8, 24));
  assert_true(whole.slice(0, 8).every((b) => b === 0) && whole.slice(24).every((b) => b === 0),
              "only the view's bytes change");
  assert_true(whole.slice(8, 24).some((b) => b !== 0), "the view's bytes change");
  const a = crypto.getRandomValues(new Uint32Array(8)).join();
  const b = crypto.getRandomValues(new Uint32Array(8)).join();
  assert_true(a !== b, "two calls differ");
  const big = crypto.getRandomValues(new BigUint64Array(2));
  assert_equals(typeof big[0], "bigint");
  const detached = new Uint8Array(new ArrayBuffer(8));
  detached.buffer.transfer();
  assert_equals(crypto.getRandomValues(detached).length, 0, "a detached view has no bytes to fill");
  let caught;
  try {
    crypto.getRandomValues(new Uint8Array(65537));
  } catch (e) {
    caught = e;
  }
  assert_true(caught instanceof QuotaExceededError && caught instanceof DOMException && caught instanceof Error,
              "a QuotaExceededError");
  assert_equals(caught.code, 22);
  assert_equals(caught.quota, null);
  assert_equals(caught.requested, null);
  assert_equals(String(caught).startsWith("QuotaExceededError: "), true, "toString");
});

test("QuotaExceededError", () => {
  const plain = new QuotaExceededError();
  assert_equals(plain.name, "QuotaExceededError");
  assert_equals(plain.message, "");
  assert_equals(plain.code, 22);
  assert_equals(plain.quota, null);
  assert_equals(plain.requested, null);
  const e = new QuotaExceededError("full", { quota: 10, requested: 12.5 });
  assert_equals(e.message, "full");
  assert_equals(e.quota, 10);
  assert_equals(e.requested, 12.5);
  assert_equals(new QuotaExceededError("x", { quota: 3 }).requested, null, "only quota");
  assert_equals(new QuotaExceededError("x", { requested: 3 }).quota, null, "only requested");
  assert_equals(new QuotaExceededError("x", { quota: 3, requested: 3 }).quota, 3, "requested equal to quota");
  assert_throws_js(RangeError, () => new QuotaExceededError("x", { quota: -1 }), "negative quota");
  assert_throws_js(RangeError, () => new QuotaExceededError("x", { requested: -1 }), "negative requested");
  assert_throws_js(RangeError, () => new QuotaExceededError("x", { quota: 5, requested: 4 }), "requested below quota");
  assert_throws_js(TypeError, () => new QuotaExceededError("x", { quota: NaN }), "quota NaN");
  assert_throws_js(TypeError, () => new QuotaExceededError("x", { requested: Infinity }), "requested Infinity");
  assert_throws_js(TypeError, () => new QuotaExceededError("x", 5), "options not a dictionary");
  assert_throws_js(TypeError, () => QuotaExceededError("x"), "called without new");
  class Sub extends QuotaExceededError {}
  const sub = new Sub("s", { quota: 1 });
  assert_true(sub instanceof Sub && sub.quota === 1, "a subclass");
  const quota = Object.getOwnPropertyDescriptor(QuotaExceededError.prototype, "quota").get;
  assert_throws_js(TypeError, () => quota.call(new DOMException("x", "QuotaExceededError")), "a DOMException is not one");
  const order = [];
  new QuotaExceededError("x", {
    get requested() { order.push("requested"); return 2; },
    get quota() { order.push("quota"); return 1; },
  });
  assert_equals(order.join(), "quota,requested", "members read in order");
});

promise_test("digest details", async () => {
  const abc = new Uint8Array([0x61, 0x62, 0x63]);
  const hex = (buffer) => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
  const sha256 = await crypto.subtle.digest("SHA-256", abc);
  assert_true(sha256 instanceof ArrayBuffer, "an ArrayBuffer");
  assert_equals(hex(sha256), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "a string algorithm");
  assert_equals(hex(await crypto.subtle.digest({ name: "sha-1" }, abc.buffer)), "a9993e364706816aba3e25717850c26c9cd0d89d",
                "an ArrayBuffer source");
  assert_equals(hex(await crypto.subtle.digest("SHA-384", new DataView(abc.buffer))),
                "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7",
                "a DataView source");
  assert_equals(hex(await crypto.subtle.digest("SHA-512", new Uint16Array(0))).slice(0, 16), "cf83e1357eefb8bd", "SHA-512");
  const offset = new Uint8Array([0, 0x61, 0x62, 0x63, 0]).subarray(1, 4);
  assert_equals(hex(await crypto.subtle.digest("SHA-256", offset)), hex(sha256), "only the view's bytes");
  assert_equals(hex(await crypto.subtle.digest("sHa-256", abc)), hex(sha256), "mixed ASCII case");
  const longName = "SHA-256".repeat(10000);
  try {
    await crypto.subtle.digest(longName, abc);
    throw new Error("accepted an oversized algorithm name");
  } catch (error) {
    assert_equals(error.name, "NotSupportedError");
    assert_true(error.message.length < 256, "error message stays bounded");
  }
  await rejectsWith("NotSupportedError", crypto.subtle.digest("SHA-224", abc), "an unknown hash");
  await rejectsWith("NotSupportedError", crypto.subtle.digest("SHA256", abc), "a name without the dash");
  await rejectsWith("NotSupportedError", crypto.subtle.digest("\u017FHA-256", abc), "U+017F does not match 's'");
  await rejectsWith("TypeError", crypto.subtle.digest("SHA-256", "abc"), "a string source");
  await rejectsWith("TypeError", crypto.subtle.digest("SHA-256", [1, 2]), "an array source");
  await rejectsWith("TypeError", crypto.subtle.digest("SHA-256"), "no data");
  await rejectsWith("TypeError", crypto.subtle.digest(), "no arguments");
  await rejectsWith("TypeError", SubtleCrypto.prototype.digest.call({}, "SHA-256", abc), "a failed brand check rejects");
  // The source is checked before the algorithm is read.
  let read = false;
  await rejectsWith("TypeError", crypto.subtle.digest({ get name() { read = true; return "SHA-256"; } }, 5), "order");
  assert_false(read, "the algorithm was not read");
  // The result arrives in a task, after the microtasks queued now.
  const order = [];
  const done = crypto.subtle.digest("SHA-256", abc).then(() => order.push("digest"));
  Promise.resolve().then(() => order.push("microtask"));
  await done;
  assert_equals(order.join(), "microtask,digest", "settled in a task");
});

// RFC 2202 and RFC 4231, test case 1.
promise_test("raw HMAC keys and known answers", async () => {
  const subtle = crypto.subtle;
  const data = new TextEncoder().encode("Hi There");
  const vectors = [
    ["SHA-1", "b617318655057264e28bc0b6fb378c8ef146be00"],
    ["SHA-256", "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"],
    ["SHA-384", "afd03944d84895626b0825f4ab46907f15f9dadbe4101ec682aa034c7cebc59cfaea9ea9076ede7f4af152e8b2fa9cb6"],
    ["SHA-512", "87aa7cdea5ef619d4ff0b4241a1d6cb02379f4e2ce4ec2787ad0b30545e17cde" +
                "daa833b7d6b8a702038b274eaea3f4e4be9d914eeb61f1702e696c203a126854"],
  ];
  for (const [hash, expected] of vectors) {
    const raw = new Uint8Array(22).subarray(1, 21).fill(11);
    const pendingKey = subtle.importKey("raw", raw, { name: "hMaC", hash }, true, ["verify", "sign"]);
    raw.fill(0);
    const key = await pendingKey;
    assert_true(key instanceof CryptoKey);
    assert_equals(key.algorithm.hash.name, hash);
    assert_equals(key.algorithm.length, 160);
    assert_equals(key.usages.join(), "sign,verify");
    assert_true(Object.isFrozen(key.usages));
    key.algorithm.hash.name = "unused";
    const exported = await subtle.exportKey("raw", key);
    assert_true(new Uint8Array(exported).every(b => b === 11));
    new Uint8Array(exported).fill(0);
    const tag = new Uint8Array(await subtle.sign("HMAC", key, data));
    assert_equals(Array.from(tag, b => b.toString(16).padStart(2, "0")).join(""), expected, hash);
    assert_true(await subtle.verify({ name: "hmac" }, key, tag, data));
    assert_false(await subtle.verify("HMAC", key, tag.subarray(1), data));
    const longer = new Uint8Array(tag.length + 1);
    longer.set(tag);
    assert_false(await subtle.verify("HMAC", key, longer, data));
    assert_true(await subtle.verify("HMAC", key, longer.subarray(0, tag.length), data));
    tag[0] ^= 1;
    assert_false(await subtle.verify("HMAC", key, tag, data));
  }
});

promise_test("HMAC enforces private usage and extraction flags", async () => {
  const subtle = crypto.subtle;
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const data = new Uint8Array([1, 2, 3]);
  const key = await subtle.importKey("raw", data, algorithm, false, ["sign"]);
  const tag = await subtle.sign("HMAC", key, data);
  Object.defineProperty(key, "extractable", { value: true });
  Object.defineProperty(key, "usages", { value: ["verify"] });
  await rejectsWith("InvalidAccessError", subtle.exportKey("raw", key), "private key");
  await rejectsWith("InvalidAccessError", subtle.verify("HMAC", key, tag, data), "sign only");
  const verifier = await subtle.importKey("raw", data, algorithm, false, ["verify"]);
  assert_true(await subtle.verify("HMAC", verifier, tag, data));
  await rejectsWith("InvalidAccessError", subtle.sign("HMAC", verifier, data), "verify only");
  await rejectsWith("TypeError", subtle.sign("HMAC", {}, data), "fake key");
  await rejectsWith("DataError", subtle.importKey("raw", new Uint8Array(), algorithm, false, ["sign"]), "empty");
  await rejectsWith("SyntaxError", subtle.importKey("raw", data, algorithm, false, ["encrypt"]), "wrong usage");
  await rejectsWith("SyntaxError", subtle.importKey("raw", data, algorithm, false, []), "no usages");
  await rejectsWith("TypeError", subtle.importKey("raw", data, "HMAC", false, ["sign"]), "missing hash");
  for (const method of ["sign", "verify", "importKey", "exportKey"]) {
    await rejectsWith("TypeError", subtle[method](), method);
    await rejectsWith("TypeError", subtle[method].call({}), method);
  }
});

promise_test("HMAC generation, key length and round trip", async () => {
  const subtle = crypto.subtle;
  const data = new Uint8Array(0);
  for (const [hash, bits] of [["SHA-1", 512], ["SHA-256", 512], ["SHA-384", 1024], ["SHA-512", 1024]]) {
    const algorithm = { name: "HMAC", hash };
    const key = await subtle.generateKey(algorithm, true, ["sign"]);
    assert_equals(key.algorithm.length, bits);
    const bytes = await subtle.exportKey("raw", key);
    assert_equals(bytes.byteLength, bits / 8);
    const second = await subtle.generateKey(algorithm, true, ["sign"]);
    const other = new Uint8Array(await subtle.exportKey("raw", second));
    assert_true(new Uint8Array(bytes).some((b, i) => b !== other[i]));
    const verifier = await subtle.importKey("raw", bytes, algorithm, false, ["verify"]);
    const tag = await subtle.sign("HMAC", key, data);
    assert_true(await subtle.verify("HMAC", verifier, tag, data));
  }
  const algorithm = { name: "HMAC", hash: "SHA-256", length: 9 };
  const key = await subtle.importKey("raw", new Uint8Array([255, 255]), algorithm, true, ["sign"]);
  assert_equals(new Uint8Array(await subtle.exportKey("raw", key)).join(), "255,128");
  const generated = await subtle.generateKey(algorithm, true, ["verify"]);
  assert_equals(new Uint8Array(await subtle.exportKey("raw", generated))[1] & 127, 0);
  algorithm.length = 0;
  await rejectsWith("OperationError", subtle.generateKey(algorithm, false, ["sign"]), "zero bits");
  algorithm.length = 8;
  await rejectsWith("DataError", subtle.importKey("raw", new Uint8Array(2), algorithm, false, ["sign"]), "short");
  algorithm.length = 17;
  await rejectsWith("DataError", subtle.importKey("raw", new Uint8Array(2), algorithm, false, ["sign"]), "long");
});

promise_test("HMAC JSON Web Key metadata, encoding and usage restrictions", async () => {
  const subtle = crypto.subtle;
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const jwk = { kty: "oct", k: "-_8", alg: "HS256", key_ops: ["sign"], ext: true, use: "sig" };
  const key = await subtle.importKey("jwk", jwk, algorithm, true, ["sign"]);
  const exported = await subtle.exportKey("jwk", key);
  assert_equals(exported.k, jwk.k);
  assert_equals(exported.kty, "oct");
  assert_equals(exported.alg, "HS256");
  assert_equals(exported.ext, true);
  assert_equals(exported.key_ops.join(), "sign");
  exported.key_ops.push("verify");
  assert_equals(key.usages.join(), "sign");
  assert_equals(new Uint8Array(await subtle.exportKey("raw", key)).join(), "251,255");
  for (const change of [{ kty: "EC" }, { alg: "HS384" }, { k: "-_8=" }, { k: "-_9" }, { k: "+/8" },
                        { k: "" }, { k: undefined }, { k: " -_8" }, { use: "enc" }, { ext: false },
                        { key_ops: ["verify"] }, { key_ops: ["sign", "sign"] }]) {
    await rejectsWith("DataError", subtle.importKey("jwk", { ...jwk, ...change }, algorithm, true, ["sign"]),
                      JSON.stringify(change));
  }
  const privateKey = await subtle.importKey("jwk", { ...jwk, ext: false }, algorithm, false, ["sign"]);
  await rejectsWith("InvalidAccessError", subtle.exportKey("jwk", privateKey), "private JWK");
});

promise_test("HMAC snapshots input and protects internal key material", async () => {
  const subtle = crypto.subtle;
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const key = await subtle.importKey("raw", bytes, algorithm, false, ["sign", "verify"]);
  const input = new Uint8Array([0, 10, 11, 0]);
  const sign = subtle.sign("HMAC", key, new DataView(input.buffer, 1, 2));
  input.fill(0);
  const tag = new Uint8Array(await sign);
  const original = new Uint8Array([10, 11]);
  const verify = subtle.verify("HMAC", key, tag, original);
  original.fill(0);
  tag.fill(0);
  assert_true(await verify);
  assert_false(await subtle.verify("HMAC", key, new Uint8Array(0), input));
  const cloned = structuredClone(key);
  assert_false(cloned === key);
  assert_false(cloned.extractable);
  await rejectsWith("InvalidAccessError", subtle.exportKey("raw", cloned), "cloned key remains private");
  await rejectsWith("TypeError", subtle.sign("HMAC", Object.create(key), input), "inherited key");
  await rejectsWith("TypeError", subtle.sign("HMAC", new Proxy(key, {}), input), "proxied key");
  await rejectsWith("NotSupportedError", subtle.sign("RSA-PSS", key, input), "wrong algorithm");
  await rejectsWith("TypeError", subtle.verify("HMAC", key, null, input), "invalid signature");
  await rejectsWith("TypeError", subtle.importKey("raw", bytes, algorithm, true, ["unknown"]), "unknown usage");
});

promise_test("AES-GCM known answer, exact view boundaries and authentication", async () => {
  const subtle = crypto.subtle;
  const source = new Uint8Array(18);
  const key = await subtle.importKey("raw", source.subarray(1, 17), "aes-gcm", true, ["encrypt", "decrypt"]);
  source.fill(9);
  const iv = new Uint8Array(14);
  const params = { name: "AES-GCM", iv: new DataView(iv.buffer, 1, 12) };
  const data = new Uint8Array(16);
  const sealed = subtle.encrypt(params, key, data);
  data.fill(1);
  iv.fill(2);
  const result = new Uint8Array(await sealed);
  assert_equals(result.toHex(), "0388dace60b6a392f328c2b971b2fe78ab6e47d42cec13bdf53a67b21257bddf");
  iv.fill(0);
  const open = subtle.decrypt(params, key, result);
  result[31] ^= 1;
  assert_equals(new Uint8Array(await open).toHex(), "00".repeat(16));
  await rejectsWith("OperationError", subtle.decrypt(params, key, result), "corrupted tag");
  await rejectsWith("OperationError", subtle.decrypt(params, key, new Uint8Array(15)), "missing tag");
});

promise_test("AES-GCM key sizes, AAD, tag sizes and JWK export", async () => {
  const subtle = crypto.subtle;
  for (const length of [128, 192, 256]) {
    const key = await subtle.generateKey({ name: "AES-GCM", length }, true, ["encrypt", "decrypt"]);
    assert_equals(key.algorithm.length, length);
    key.algorithm.name = "HMAC";
    const jwk = await subtle.exportKey("jwk", key);
    assert_equals(jwk.alg, `A${length}GCM`);
    assert_equals(jwk.key_ops.join(), "encrypt,decrypt");
    const verifier = await subtle.importKey("jwk", jwk, "AES-GCM", false, ["decrypt"]);
    await rejectsWith("InvalidAccessError", subtle.exportKey("raw", verifier), "nonextractable");
    for (const tagLength of [96, 104, 112, 120, 128]) {
      const additionalData = new Uint8Array([1, 2]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const params = { name: "AES-GCM", iv, tagLength, additionalData };
      const input = new Uint8Array(tagLength === 96 ? 0 : 7);
      const ciphertext = await subtle.encrypt(params, key, input);
      assert_equals(ciphertext.byteLength, input.length + tagLength / 8);
      assert_equals((await subtle.decrypt(params, verifier, ciphertext)).byteLength, input.length);
      additionalData[0] ^= 1;
      await rejectsWith("OperationError", subtle.decrypt(params, verifier, ciphertext), "wrong AAD");
      await rejectsWith("InvalidAccessError", subtle.encrypt(params, verifier, input), "decrypt only");
    }
    for (const invalid of [{ use: "sig" }, { alg: "HS256" }, { key_ops: ["encrypt"] }, { ext: false }]) {
      await rejectsWith("DataError", subtle.importKey("jwk", { ...jwk, ...invalid },
                        "AES-GCM", true, ["decrypt"]), "bad JWK");
    }
  }
});

promise_test("AES-GCM rejects bad parameters and incompatible keys", async () => {
  const subtle = crypto.subtle;
  const data = new Uint8Array(16);
  const params = { name: "AES-GCM", iv: new Uint8Array(12) };
  const key = await subtle.importKey("raw", data, params, false, ["encrypt"]);
  const mac = await subtle.importKey("raw", data, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  await rejectsWith("InvalidAccessError", subtle.encrypt(params, mac, data), "wrong key");
  await rejectsWith("InvalidAccessError", subtle.sign("HMAC", key, data), "wrong signing key");
  await rejectsWith("TypeError", subtle.encrypt("AES-GCM", key, data), "missing IV");
  await rejectsWith("TypeError", subtle.encrypt(params, {}, data), "fake key");
  await rejectsWith("OperationError", subtle.encrypt({ ...params, tagLength: 99 }, key, data), "tag size");
  await rejectsWith("OperationError", subtle.encrypt({ ...params, iv: data.subarray(0, 0) }, key, data), "IV");
  await rejectsWith("DataError", subtle.importKey("raw", data.subarray(1), params, false, ["encrypt"]), "size");
  await rejectsWith("SyntaxError", subtle.importKey("raw", data, params, false, ["sign"]), "usage");
  await rejectsWith("OperationError", subtle.generateKey({ ...params, length: 160 }, true, ["encrypt"]), "size");
  for (const method of ["encrypt", "decrypt", "generateKey"]) {
    await rejectsWith("TypeError", subtle[method](), method);
    await rejectsWith("TypeError", subtle[method].call({}), method);
  }
});

promise_test("key wrapping rejects fake keys, missing arguments and invalid receivers", async () => {
  const key = {};
  const data = new Uint8Array(1);
  const calls = [
    ["wrapKey", ["raw", key, key, "AES-KW"], 4],
    ["unwrapKey", ["raw", data, key, "AES-KW", "AES-GCM", false, []], 7],
  ];
  for (const [name, args, required] of calls) {
    await rejectsWith("TypeError", crypto.subtle[name](...args), name);
    await rejectsWith("TypeError", crypto.subtle[name](...args.slice(0, required - 1)), `${name} with too few arguments`);
    await rejectsWith("TypeError", SubtleCrypto.prototype[name].call({}, ...args), `${name} brand check`);
  }
});

test("randomUUID details", () => {
  const seen = new Set();
  for (let i = 0; i < 1000; i++) {
    seen.add(crypto.randomUUID());
  }
  assert_equals(seen.size, 1000, "no repeats in 1000");
  assert_equals(crypto.randomUUID.length, 0);
});

test("structured clone refuses crypto objects", () => {
  for (const value of [crypto, crypto.subtle]) {
    assert_throws_dom("DataCloneError", () => structuredClone(value), Object.prototype.toString.call(value));
  }
});

promise_test("changing the built-ins does not change crypto", async () => {
  const saved = {
    join: Array.prototype.join,
    toString: Number.prototype.toString,
    padStart: String.prototype.padStart,
    toLowerCase: String.prototype.toLowerCase,
    toUpperCase: String.prototype.toUpperCase,
    then: Promise.prototype.then,
  };
  let called = false;
  Array.prototype.join = function () { called = true; return ""; };
  Number.prototype.toString = function () { called = true; return ""; };
  String.prototype.padStart = function () { called = true; return ""; };
  String.prototype.toLowerCase = function () { called = true; return ""; };
  String.prototype.toUpperCase = function () { called = true; return ""; };
  let uuid;
  let promise;
  try {
    uuid = crypto.randomUUID();
    promise = crypto.subtle.digest("sha-256", new Uint8Array(1));
  } finally {
    Object.assign(Array.prototype, { join: saved.join });
    Object.assign(Number.prototype, { toString: saved.toString });
    Object.assign(String.prototype, { padStart: saved.padStart, toLowerCase: saved.toLowerCase, toUpperCase: saved.toUpperCase });
  }
  assert_equals(called, false, "no user code ran");
  assert_true(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(uuid), `uuid ${uuid}`);
  assert_equals((await promise).byteLength, 32, "the digest");
});

Promise.all(pending).then(() => {
  console.log(`crypto done: ${checks} checks, ${failures} failed`);
  if (failures > 0) {
    Forge.exitCode = 1;
  }
});
