// Phase 10.7: standalone FormData compatibility checks. Run with node tests/web-formdata.js.
"use strict";

const pending = [];
let failures = 0;

function test(name, body) {
  pending.push(Promise.resolve().then(body).catch(error => {
    failures++;
    console.log(`FORMDATA FAIL ${name}: ${error}`);
  }));
}

function equal(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

function checkValues(actual, expected, label) {
  equal(actual.length, expected.length, `${label} length`);
  expected.forEach((value, i) => equal(actual[i], value, `${label} ${i}`));
}

function checkEntries(iterable, expected) {
  const entries = Array.from(iterable);
  equal(entries.length, expected.length, "entry count");
  expected.forEach(([key, value], i) => {
    equal(Array.isArray(entries[i]), true, `entry ${i} array`);
    equal(entries[i].length, 2, `entry ${i} length`);
    equal(entries[i][0], key, `entry ${i} key`);
    equal(entries[i][1], value, `entry ${i} value`);
  });
}

test("empty forms report missing keys consistently", () => {
  const form = new FormData();
  equal(form.has("missing"), false, "missing has");
  equal(form.get("missing"), null, "missing get");
  const values = form.getAll("missing");
  equal(Array.isArray(values), true, "getAll array");
  checkValues(values, [], "missing getAll");
  equal(form.delete("missing"), undefined, "missing delete");
  checkEntries(form, []);
});

test("append preserves duplicates and get returns the first value", () => {
  const form = new FormData();
  equal(form.append("a", "first"), undefined, "append result");
  form.append("b", "middle");
  form.append("a", "second");
  form.append("a", "third");
  equal(form.has("a"), true, "present key");
  equal(form.get("a"), "first", "first duplicate");
  checkValues(form.getAll("a"), ["first", "second", "third"], "duplicates");
  checkEntries(form, [
    ["a", "first"], ["b", "middle"], ["a", "second"], ["a", "third"]
  ]);
});

test("empty strings, Unicode and case-sensitive keys remain distinct", () => {
  const form = new FormData();
  form.append("", "");
  form.append("Key", "upper");
  form.append("key", "lower");
  form.append("é", "🌍");
  equal(form.has(""), true, "empty key");
  equal(form.get(""), "", "empty value");
  equal(form.get("Key"), "upper", "uppercase key");
  equal(form.get("key"), "lower", "lowercase key");
  equal(form.has("KEY"), false, "different case");
  equal(form.get("é"), "🌍", "Unicode value");
});

test("getAll returns independent snapshots", () => {
  const form = new FormData();
  form.append("a", "one");
  form.append("a", "two");
  const first = form.getAll("a");
  const second = form.getAll("a");
  equal(first === second, false, "snapshot identity");
  first[0] = "changed";
  first.push("extra");
  checkValues(form.getAll("a"), ["one", "two"], "stored values");
  form.append("a", "three");
  checkValues(second, ["one", "two"], "earlier snapshot");
});

test("set replaces the first entry and removes later duplicates", () => {
  const form = new FormData();
  form.append("before", "1");
  form.append("a", "old");
  form.append("middle", "2");
  form.append("a", "duplicate");
  form.append("after", "3");
  equal(form.set("a", "new"), undefined, "set result");
  equal(form.get("a"), "new", "replacement");
  checkValues(form.getAll("a"), ["new"], "remaining values");
  checkEntries(form, [
    ["before", "1"], ["a", "new"], ["middle", "2"], ["after", "3"]
  ]);
});

test("set appends a missing key at the end", () => {
  const form = new FormData();
  form.append("a", "one");
  form.append("a", "two");
  form.set("b", "three");
  checkEntries(form, [["a", "one"], ["a", "two"], ["b", "three"]]);
});

test("delete removes every matching entry and preserves other ordering", () => {
  const form = new FormData();
  form.append("a", "one");
  form.append("b", "two");
  form.append("a", "three");
  form.append("c", "four");
  form.append("a", "five");
  equal(form.delete("a"), undefined, "delete result");
  equal(form.has("a"), false, "deleted has");
  equal(form.get("a"), null, "deleted get");
  checkValues(form.getAll("a"), [], "deleted getAll");
  form.delete("a");
  checkEntries(form, [["b", "two"], ["c", "four"]]);
  form.append("a", "six");
  checkEntries(form, [["b", "two"], ["c", "four"], ["a", "six"]]);
});

test("default iterator, entries, keys and values preserve insertion order", () => {
  const form = new FormData();
  form.append("a", "one");
  form.append("b", "two");
  form.append("a", "three");
  const expected = [["a", "one"], ["b", "two"], ["a", "three"]];
  checkEntries(form, expected);
  checkEntries(form.entries(), expected);
  checkValues(Array.from(form.keys()), ["a", "b", "a"], "keys");
  checkValues(Array.from(form.values()), ["one", "two", "three"], "values");
  const iterator = form[Symbol.iterator]();
  equal(iterator[Symbol.iterator](), iterator, "iterable iterator");
  const first = iterator.next();
  equal(first.done, false, "first iterator result");
  checkValues(first.value, ["a", "one"], "first entry");
  checkEntries(iterator, expected.slice(1));
  equal(iterator.next().done, true, "exhausted iterator");
});

test("forEach receives value, key, form and the supplied receiver", () => {
  const form = new FormData();
  form.append("a", "one");
  form.append("b", "two");
  form.append("a", "three");
  const receiver = {};
  const visited = [];
  const result = form.forEach(function(value, key, owner) {
    equal(this, receiver, "callback receiver");
    equal(owner, form, "callback form");
    visited.push([key, value]);
  }, receiver);
  equal(result, undefined, "forEach result");
  checkEntries(visited, [["a", "one"], ["b", "two"], ["a", "three"]]);
});

test("non-Blob values and keys are converted to strings", () => {
  const form = new FormData();
  form.append(123, 42);
  form.append("value", true);
  form.append("value", false);
  form.append("value", null);
  form.append("value", undefined);
  form.append("value", 0);
  equal(form.get("123"), "42", "numeric key and value");
  equal(form.has(123), true, "numeric lookup");
  checkValues(form.getAll("value"),
              ["true", "false", "null", "undefined", "0"], "coerced values");
  form.set(123, false);
  equal(form.get(123), "false", "coerced replacement");
  form.delete(123);
  equal(form.has("123"), false, "coerced deletion");
});

test("object values are converted once when stored", () => {
  const form = new FormData();
  let calls = 0;
  const value = {
    toString() {
      calls++;
      return `value-${calls}`;
    }
  };
  form.append("item", value);
  equal(calls, 1, "append conversion count");
  equal(form.get("item"), "value-1", "stored append value");
  equal(calls, 1, "read conversion count");
  form.set("item", value);
  equal(calls, 2, "set conversion count");
  equal(form.get("item"), "value-2", "stored set value");
  equal(calls, 2, "final conversion count");
});

test("File values retain identity and metadata without a filename override", async () => {
  const form = new FormData();
  const file = new File(["abc"], "original.txt", {
    type: "text/plain",
    lastModified: 1700000000123
  });
  form.append("upload", file);
  const stored = form.get("upload");
  equal(stored === file, true, "File identity");
  equal(stored instanceof File, true, "File instance");
  equal(stored.name, "original.txt", "original filename");
  equal(stored.type, "text/plain", "original type");
  equal(stored.size, 3, "original size");
  equal(stored.lastModified, 1700000000123, "original timestamp");
  equal(await stored.text(), "abc", "original contents");
  equal(form.getAll("upload")[0] === file, true, "getAll File identity");
});

test("Blob values become Files with the default filename", async () => {
  const form = new FormData();
  const blob = new Blob(["abc"], { type: "TEXT/PLAIN" });
  form.append("upload", blob);
  const stored = form.get("upload");
  equal(stored instanceof File, true, "wrapped File");
  equal(stored instanceof Blob, true, "wrapped Blob");
  equal(stored === blob, false, "wrapper identity");
  equal(stored.name, "blob", "default filename");
  equal(stored.type, "text/plain", "wrapped type");
  equal(stored.size, 3, "wrapped size");
  equal(await stored.text(), "abc", "wrapped contents");
  equal(form.get("upload") === stored, true, "stable wrapper identity");
});

test("explicit Blob filenames preserve binary contents and MIME type", async () => {
  const form = new FormData();
  const blob = new Blob([new Uint8Array([0, 128, 255])], {
    type: "application/octet-stream"
  });
  form.append("upload", blob, "bytes.bin");
  form.append("upload", blob, "");
  const files = form.getAll("upload");
  equal(files.length, 2, "file count");
  equal(files[0].name, "bytes.bin", "explicit filename");
  equal(files[1].name, "", "empty filename");
  for (const file of files) {
    equal(file instanceof File, true, "stored File");
    equal(file.type, "application/octet-stream", "binary type");
    equal(file.size, 3, "binary size");
    checkValues(new Uint8Array(await file.arrayBuffer()),
                [0, 128, 255], "binary contents");
  }
});

test("a File filename override creates a new File without changing the source", async () => {
  const form = new FormData();
  const file = new File(["abc"], "original.txt", {
    type: "text/plain",
    lastModified: 1234567890123
  });
  form.append("upload", file, "renamed.txt");
  const stored = form.get("upload");
  equal(stored instanceof File, true, "renamed File");
  equal(stored === file, false, "renamed identity");
  equal(stored.name, "renamed.txt", "overridden filename");
  equal(stored.type, file.type, "preserved type");
  equal(stored.size, file.size, "preserved size");
  equal(stored.lastModified, file.lastModified, "preserved timestamp");
  equal(await stored.text(), "abc", "preserved contents");
  equal(file.name, "original.txt", "source filename");
  equal(await file.text(), "abc", "source contents");
});

test("set replaces mixed duplicates with Blob and File values", async () => {
  const form = new FormData();
  const blob = new Blob(["replacement"], { type: "text/plain" });
  const file = new File(["final"], "final.txt", { lastModified: 42 });
  form.append("before", "one");
  form.append("upload", "old");
  form.append("after", "two");
  form.append("upload", file);
  form.set("upload", blob, "replacement.txt");
  const stored = form.get("upload");
  equal(stored instanceof File, true, "replacement File");
  equal(stored.name, "replacement.txt", "replacement filename");
  equal(stored.type, "text/plain", "replacement type");
  equal(await stored.text(), "replacement", "replacement contents");
  checkEntries(form, [["before", "one"], ["upload", stored], ["after", "two"]]);
  form.set("upload", file);
  equal(form.get("upload") === file, true, "set File identity");
  checkValues(form.getAll("upload"), [file], "set File values");
  form.set("upload", blob);
  equal(form.get("upload").name, "blob", "set default filename");
  form.set("upload", "text");
  equal(form.get("upload"), "text", "string replacement");
});

test("filename arguments require Blob values", () => {
  const form = new FormData();
  form.append("item", "original");
  for (const method of ["append", "set"]) {
    let threw = false;
    try {
      form[method]("item", "text", "name.txt");
    } catch (error) {
      equal(error instanceof TypeError, true, `${method} TypeError`);
      threw = true;
    }
    equal(threw, true, `${method} rejected invalid filename argument`);
    checkValues(form.getAll("item"), ["original"], "unchanged entries");
  }
});

// Keep the event loop alive if a read never settles.
const timeout = setTimeout(() => {
  throw new Error("FORMDATA FAIL timed out waiting for reads");
}, 5000);

Promise.all(pending).then(() => {
  clearTimeout(timeout);
  console.log(`formdata done: ${pending.length} checks, ${failures} failed`);
  if (failures) throw new Error("FormData compatibility checks failed");
});
