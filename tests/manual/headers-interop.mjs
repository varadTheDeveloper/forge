import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

if (process.argv.length !== 3) {
  console.error("Usage: node tests/manual/headers-interop.mjs <path-to-forge.exe>");
  process.exit(2);
}

const forge = resolve(process.argv[2]);

function trials(seed) {
  let state = seed;
  function random(n) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * n);
  }

  const results = [];
  const headers = new Headers();
  const names = ["Accept", "X-One", "X-Two", "Content-Type", "Cache-Control",
    "Set-Cookie", "X-Alpha", "X-Zulu", "X-0", "X_Test", "X.Mixed"];
  const values = ["", "alpha", "beta", "a, b", "a=b", "one  two", "a\tb", "42"];
  const padding = ["", " ", "\t", " \t ", "\t  "];

  function mixedCase(name) {
    return Array.from(name, c => random(2) ? c.toUpperCase() : c.toLowerCase()).join("");
  }

  function record(operation, ...data) {
    results.push([operation, ...data]);
  }

  function snapshot(label) {
    const entries = Array.from(headers);
    const visited = [];
    headers.forEach((value, key, owner) => visited.push([key, value, owner === headers]));
    record(label, entries, Array.from(headers.keys()), Array.from(headers.values()),
      Array.from(headers.entries()), visited, headers.getSetCookie());
  }

  headers.append("Set-Cookie", "a=1; Path=/");
  headers.append("SET-cookie", "b=2; Expires=Wed, 21 Oct 2037 07:28:00 GMT");
  headers.append("x-one", " \t first \t ");
  headers.append("X-ONE", "\tsecond ");
  headers.set("Accept", " text/plain ");
  record("initial-get", headers.get("set-cookie"), headers.get("X-One"));
  snapshot("initial");
  headers.set("sEt-CoOkIe", "c=3; HttpOnly");
  snapshot("cookie-replace");
  headers.delete("SET-COOKIE");
  snapshot("cookie-delete");

  for (let i = 0; i < 800; ++i) {
    const name = mixedCase(names[random(names.length)]);
    const raw = name.toLowerCase() === "set-cookie"
      ? `id${random(8)}=${random(1000)}; Path=/`
      : values[random(values.length)];
    const value = padding[random(padding.length)] + raw + padding[random(padding.length)];
    const op = ["append", "set", "delete", "get", "has"][random(5)];
    if (op === "append" || op === "set") headers[op](name, value);
    else if (op === "delete") headers.delete(name);
    const key = mixedCase(name);
    record(op, name, value, headers.get(key), headers.has(key), headers.getSetCookie());
    if (i % 13 === 0) snapshot(`iteration-${i}`);
  }
  snapshot("final");

  for (const name of ["", "bad name", "bad:name", "bad\tname", "bad\nname",
    "bad\rname", "bad\0name", "bad/name", "(bad)", "bad@name", " bad", "bad "]) {
    for (const op of ["append", "set", "delete", "get", "has"]) {
      let outcome = "accepted";
      try {
        if (op === "append" || op === "set") headers[op](name, "value");
        else headers[op](name);
      } catch (error) {
        outcome = error.name;
      }
      record("invalid-name", op, name, outcome);
    }
  }
  snapshot("after-invalid-names");

  for (const kind of ["entries", "keys", "values"]) {
    const live = new Headers([["X-B", "2"], ["X-D", "4"], ["X-F", "6"]]);
    const iterator = live[kind]();
    record("live-first", kind, iterator.next().value);
    live.set("X-D", "updated");
    live.append("X-E", "5");
    live.delete("X-F");
    record("live-rest", kind, Array.from(iterator), iterator.next().done);
  }

  const live = new Headers([["X-A", "1"], ["X-C", "3"], ["X-E", "5"]]);
  const seen = [];
  live.forEach((value, key, owner) => {
    seen.push([key, value, owner === live]);
    if (key === "x-a") {
      owner.set("X-C", "changed");
      owner.append("X-D", "4");
      owner.delete("X-E");
    }
  });
  record("live-forEach", seen, Array.from(live));
  return results;
}

const seeds = [0x12345678, 0xdeadbeef, 0x9e3779b9];
const directory = mkdtempSync(join(tmpdir(), "forge-headers-"));
try {
  const script = join(directory, "headers-interop.js");
  let count = 0;
  for (const seed of seeds) {
    const expected = trials(seed);
    writeFileSync(script, `console.log(JSON.stringify((${trials.toString()})(${seed})));\n`);
    const output = execFileSync(forge, [script], {
      encoding: "utf8", timeout: 30000, maxBuffer: 16 * 1024 * 1024,
    });
    const actual = JSON.parse(output);
    if (!Array.isArray(actual)) throw new Error(`Seed ${seed}: expected an array`);
    for (let i = 0; i < Math.max(expected.length, actual.length); ++i) {
      const node = JSON.stringify(expected[i]);
      const result = JSON.stringify(actual[i]);
      if (node !== result) {
        throw new Error(`Seed ${seed}, record ${i}\nNode:  ${node}\nForge: ${result}`);
      }
    }
    count += expected.length;
  }
  console.log(`PASS Headers interop (${seeds.length} seeds, ${count} records)`);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
