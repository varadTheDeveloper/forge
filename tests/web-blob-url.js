(() => {
  "use strict";

  let checks = 0;
  let failed = 0;

  function check(condition, name) {
    ++checks;
    if (!condition) {
      ++failed;
      console.log("BLOB-URL FAIL: " + name);
    }
  }

  function throwsTypeError(fn, name) {
    try {
      fn();
      check(false, name);
    } catch (error) {
      check(error instanceof TypeError, name);
    }
  }

  function checkURL(value, name) {
    check(typeof value === "string", name + " returns a string");
    const parsed = new URL(value);
    check(parsed.protocol === "blob:", name + " protocol");
    check(parsed.href === value, name + " round trip");
    check(parsed.pathname.length > 0, name + " nonempty path");
    check(parsed.search === "", name + " no query");
    check(parsed.hash === "", name + " no fragment");
  }

  try {
    check(typeof URL.createObjectURL === "function", "createObjectURL exists");
    check(typeof URL.revokeObjectURL === "function", "revokeObjectURL exists");
    check(URL.createObjectURL.length === 1, "createObjectURL length");
    check(URL.revokeObjectURL.length === 1, "revokeObjectURL length");

    const blob = new Blob(["hello"], { type: "text/plain" });
    const first = URL.createObjectURL(blob);
    const second = URL.createObjectURL(blob);
    const empty = URL.createObjectURL(new Blob());

    checkURL(first, "first Blob URL");
    checkURL(second, "second Blob URL");
    checkURL(empty, "empty Blob URL");
    check(new Set([first, second, empty]).size === 3, "fresh unique URLs");

    const file = new File(["hello"], "hello.txt", { type: "text/plain" });
    const fileURL = URL.createObjectURL(file);
    checkURL(fileURL, "File URL");
    check(fileURL !== first && fileURL !== second && fileURL !== empty,
          "File URL is unique");

    throwsTypeError(() => URL.createObjectURL(), "missing Blob");
    throwsTypeError(() => URL.revokeObjectURL(), "missing URL");

    const invalid = [
      undefined, null, false, 0, 1n, "hello", Symbol("blob"),
      {}, [], new ArrayBuffer(4), new Uint8Array(4),
      Object.create(Blob.prototype),
      Object.create(File.prototype),
      { [Symbol.toStringTag]: "Blob", size: 0, type: "" },
      { [Symbol.toStringTag]: "File", name: "fake.txt", size: 0 }
    ];

    invalid.forEach((value, index) => {
      throwsTypeError(() => URL.createObjectURL(value), "invalid Blob " + index);
    });

    throwsTypeError(() => URL.revokeObjectURL(Symbol("url")), "Symbol URL");

    const sentinel = new Error("coercion");
    const throwing = {
      [Symbol.toPrimitive]() { throw sentinel; }
    };
    try {
      URL.revokeObjectURL(throwing);
      check(false, "coercion exception propagated");
    } catch (error) {
      check(error === sentinel, "coercion exception identity");
    }

    let conversions = 0;
    const coercible = {
      toString() {
        ++conversions;
        return first;
      }
    };
    check(URL.revokeObjectURL(coercible) === undefined, "coerced revocation");
    check(conversions === 1, "URL coerced exactly once");
    check(URL.revokeObjectURL(first) === undefined, "repeat revocation");

    for (const value of [second, empty, fileURL, "", "invalid", "blob:",
                         "https://example.com/", null, undefined, 42]) {
      check(URL.revokeObjectURL(value) === undefined, "revoke " + value);
      check(URL.revokeObjectURL(value) === undefined, "revoke again " + value);
    }

    const fresh = URL.createObjectURL(blob);
    checkURL(fresh, "Blob URL after revocation");
    check(![first, second, empty, fileURL].includes(fresh), "no URL reuse");
    check(URL.revokeObjectURL(fresh) === undefined, "final revocation");
  } catch (error) {
    check(false, "unexpected exception: " + error);
  }

  console.log("blob-url done: " + checks + " checks, " + failed + " failed");
})();
