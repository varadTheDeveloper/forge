"use strict";

(async () => {
  let checks = 0;
  let failed = 0;
  const log = typeof print === "function" ? print : console.log;

  function check(condition, label) {
    ++checks;
    if (!condition) {
      ++failed;
      log("BLOB-CLONE FAIL: " + label);
    }
  }

  function expectDataCloneError(fn, label) {
    try {
      fn();
      check(false, label + " did not throw");
    } catch (error) {
      check(error.name === "DataCloneError", label + " wrong exception: " + error);
    }
  }

  const input = new Uint8Array([65, 0, 66, 255]);
  const blob = new Blob([input], { type: "APPLICATION/OCTET-STREAM" });
  const file = new File([blob], "sample.bin", {
    type: "APPLICATION/X-FORGE",
    lastModified: 1234567890123
  });
  input.fill(0);

  blob.extra = "ignored";
  file.extra = { value: 42 };
  for (const value of [blob, file]) {
    Object.defineProperty(value, "trap", {
      enumerable: true,
      get() { throw new Error("expando getter invoked"); }
    });
  }

  let getterCalls = 0;
  const source = {
    blob, file,
    aliases: [blob, file, blob],
    get nested() {
      ++getterCalls;
      return structuredClone({ blob, file });
    }
  };
  source.self = source;
  source.aliases.push(source);

  async function checkBytes(value, label) {
    const bytes = new Uint8Array(await value.arrayBuffer());
    check(bytes.join(",") === "65,0,66,255", label + " bytes");
    bytes.fill(0);
    const fresh = new Uint8Array(await value.arrayBuffer());
    check(fresh.join(",") === "65,0,66,255", label + " immutable bytes");
  }

  async function verify(copy, label) {
    check(copy !== source, label + " distinct root");
    check(copy.self === copy, label + " self cycle");
    check(copy.aliases[3] === copy, label + " array cycle");
    check(copy.blob instanceof Blob, label + " Blob brand");
    check(!(copy.blob instanceof File), label + " Blob is not File");
    check(copy.file instanceof File && copy.file instanceof Blob, label + " File brand");
    check(copy.blob !== blob && copy.file !== file, label + " distinct objects");
    check(copy.aliases[0] === copy.blob && copy.aliases[2] === copy.blob,
          label + " Blob identity");
    check(copy.aliases[1] === copy.file, label + " File identity");
    check(copy.blob.size === 4 && copy.blob.type === "application/octet-stream",
          label + " Blob metadata");
    check(copy.file.size === 4 && copy.file.type === "application/x-forge",
          label + " File size and type");
    check(copy.file.name === "sample.bin", label + " File name");
    check(copy.file.lastModified === 1234567890123, label + " File lastModified");
    for (const key of ["blob", "file"]) {
      const value = copy[key];
      check(!("extra" in value) && !("trap" in value), label + " " + key + " expandos");
      check(copy.nested[key] !== value && copy.nested[key] !== source[key],
            label + " nested " + key + " identity");
      check(copy.nested[key] instanceof (key === "file" ? File : Blob),
            label + " nested " + key + " brand");
      await checkBytes(value, label + " " + key);
      await checkBytes(copy.nested[key], label + " nested " + key);
    }
  }

  const { port1, port2 } = new MessageChannel();
  let timer;
  try {
    const copy = structuredClone(source);
    check(getterCalls === 1, "structuredClone getter count");
    await verify(copy, "structuredClone");

    for (const value of [blob, file]) {
      const name = value === blob ? "Blob" : "File";
      expectDataCloneError(() => structuredClone(value, { transfer: [value] }),
                           "structuredClone transfer " + name);
      expectDataCloneError(() => port1.postMessage(value, [value]),
                           "MessageChannel transfer " + name);
    }

    const received = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("MessageChannel timeout")), 5000);
      port2.onmessage = event => resolve(event.data);
      port2.onmessageerror = () => reject(new Error("MessageChannel messageerror"));
      port1.postMessage(source);
    });
    check(getterCalls === 2, "MessageChannel getter count");
    await verify(received, "MessageChannel");
    await checkBytes(blob, "original Blob");
    await checkBytes(file, "original File");
  } catch (error) {
    check(false, String(error));
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    port1.close();
    port2.close();
  }

  if (failed === 0) log("blob-clone done: " + checks + " checks, 0 failed");
  else log("BLOB-CLONE FAIL: " + failed + " of " + checks + " checks failed");
})().catch(error => {
  const log = typeof print === "function" ? print : console.log;
  log("BLOB-CLONE FAIL: " + error);
});
