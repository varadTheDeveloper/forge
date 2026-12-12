(async () => {
  "use strict";

  let checks = 0;
  const subtle = crypto.subtle;
  const data = new Uint8Array([1, 2, 3, 4, 5]);

  function check(condition, label) {
    if (!condition) throw new Error(label);
    ++checks;
  }

  function equal(a, b) {
    const x = new Uint8Array(a);
    const y = new Uint8Array(b);
    return x.length === y.length && x.every((v, i) => v === y[i]);
  }

  async function rejects(operation, name, label) {
    try {
      await operation();
    } catch (error) {
      check(error.name === name, `${label}: ${error.name}`);
      return;
    }
    throw new Error(`${label}: unexpectedly succeeded`);
  }

  async function send(value) {
    const { port1, port2 } = new MessageChannel();
    try {
      return await new Promise((resolve, reject) => {
        port2.onmessage = event => resolve(event.data);
        port2.onmessageerror = () => reject(new Error("messageerror"));
        port1.postMessage(value);
      });
    } finally {
      port1.close();
      port2.close();
    }
  }

  const hmac = await subtle.generateKey(
    { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"]
  );
  const aes = await subtle.generateKey(
    { name: "AES-GCM", length: 128 }, false, ["encrypt", "decrypt"]
  );
  const hkdf = await subtle.importKey("raw", data, "HKDF", false, ["deriveBits"]);
  const wrap = await subtle.generateKey(
    { name: "AES-GCM", length: 128 }, false, ["wrapKey"]
  );
  const params = {
    name: "HKDF", hash: "SHA-256",
    salt: new Uint8Array([6, 7]), info: new Uint8Array([8, 9])
  };
  const signature = await subtle.sign("HMAC", hmac, data);
  const bits = await subtle.deriveBits(params, hkdf, 256);

  await rejects(() => structuredClone(hmac, { transfer: [hmac] }),
    "DataCloneError", "CryptoKey transfer");
  const { port1, port2 } = new MessageChannel();
  try {
    await rejects(() => port1.postMessage(hmac, [hmac]),
      "DataCloneError", "CryptoKey postMessage transfer");
  } finally {
    port1.close();
    port2.close();
  }

  for (const clone of [value => structuredClone(value), send]) {
    const copy = await clone({ hmac, again: hmac, aes, hkdf, wrap });
    const key = copy.hmac;
    check(key instanceof CryptoKey && key !== hmac, "distinct CryptoKey");
    check(key === copy.again, "repeated reference");
    check(key.type === "secret" && !key.extractable, "HMAC metadata");
    check(key.algorithm.name === "HMAC" && key.algorithm.length === 256 &&
      key.algorithm.hash.name === "SHA-256", "HMAC algorithm");
    check(key.usages.length === 1 && key.usages[0] === "sign", "HMAC usages");
    check(equal(await subtle.sign("HMAC", key, data), signature), "HMAC sign");
    await rejects(() => subtle.exportKey("raw", key),
      "InvalidAccessError", "non-extractable HMAC");

    const gcm = { name: "AES-GCM", iv: crypto.getRandomValues(new Uint8Array(12)) };
    const encrypted = await subtle.encrypt(gcm, copy.aes, data);
    check(equal(await subtle.decrypt(gcm, aes, encrypted), data), "AES-GCM roundtrip");
    check(equal(await subtle.deriveBits(params, copy.hkdf, 256), bits), "HKDF bits");
    check(copy.wrap.usages.length === 1 && copy.wrap.usages[0] === "wrapKey",
      "wrapping-only usages");
    await rejects(() => subtle.encrypt(gcm, copy.wrap, data),
      "InvalidAccessError", "wrapping-only encrypt");

    key.algorithm.name = "AES-GCM";
    key.algorithm.hash.name = "SHA-512";
    check(hmac.algorithm.name === "HMAC" && hmac.algorithm.hash.name === "SHA-256",
      "independent algorithm metadata");
    check(equal(await subtle.sign("HMAC", key, data), signature), "internal HMAC algorithm");
    copy.aes.algorithm.name = "AES-CBC";
    await rejects(() => subtle.encrypt(
      { name: "AES-CBC", iv: new Uint8Array(16) }, copy.aes, data
    ), "InvalidAccessError", "mutated algorithm authorization");
    check(equal(await subtle.decrypt(gcm, copy.aes, encrypted), data), "internal AES-GCM algorithm");
  }

  console.log(`key-clone done: ${checks} checks, 0 failed`);
})().catch(error => console.log("KEY-CLONE FAIL", String(error)));
