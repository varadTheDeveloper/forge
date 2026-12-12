"use strict";

{
  const output = typeof print === "function" ? print : console.log.bind(console);
  let checks = 0;
  let failed = 0;

  function check(condition, label) {
    ++checks;
    if (!condition) {
      ++failed;
      output("HEADERS FAIL " + label);
    }
  }

  function equal(actual, expected, label) {
    check(JSON.stringify(actual) === JSON.stringify(expected), label);
  }

  function rejects(operation, label) {
    let rejected = false;
    try {
      operation();
    } catch (error) {
      rejected = error instanceof TypeError;
    }
    check(rejected, label);
  }

  const h = new Headers([["Z", "  last\t"], ["A", "1"], ["a", "2"]]);
  equal([...h], [["a", "1, 2"], ["z", "last"]], "sorted combined entries");
  equal([...h.keys()], ["a", "z"], "keys");
  equal([...h.values()], ["1, 2", "last"], "values");
  check(h.has("A") && h.get("a") === "1, 2", "case insensitive");
  check(h.get("missing") === null, "missing");
  h.set("A", "3");
  check(h.get("a") === "3", "replace");
  h.delete("A");
  check(!h.has("a"), "delete");
  equal([...new Headers({ B: 2, a: true })], [["a", "true"], ["b", "2"]], "record");
  equal([...new Headers(new Map([["X", 7]]))], [["x", "7"]], "iterable");
  equal([...new Headers()], [], "empty");

  const cookies = new Headers();
  cookies.append("Set-Cookie", "a=1; Expires=Wed, 21 Oct 2037 07:28:00 GMT");
  cookies.append("SET-cookie", "b=2");
  const values = ["a=1; Expires=Wed, 21 Oct 2037 07:28:00 GMT", "b=2"];
  equal(cookies.getSetCookie(), values, "separate cookies");
  equal(cookies.get("set-cookie"), values.join(", "), "combined cookie get");
  equal([...cookies.values()], values, "cookie iteration");
  equal(new Headers(cookies).getSetCookie(), values, "cookie copy");
  cookies.getSetCookie()[0] = "changed";
  equal(cookies.getSetCookie(), values, "cookie snapshot");
  cookies.set("set-cookie", "c=3");
  equal(cookies.getSetCookie(), ["c=3"], "cookie replacement");
  cookies.delete("set-cookie");
  equal(cookies.getSetCookie(), [], "cookie deletion");

  const valid = new Headers();
  valid.set("!#$%&'*+-.^_`|~09AZaz", "\r\n\t \v\f\u00ff \t\r\n");
  equal([...valid.values()], ["\v\f\u00ff"], "token and HTTP whitespace");
  valid.set("x", "\r\n \t");
  check(valid.get("x") === "", "empty normalized value");
  for (const name of ["", "a b", "a:", "a\t", "\u00e4", "a\0", "a\n", "a/", "a\u0100"])
    rejects(() => valid.has(name), "invalid name " + JSON.stringify(name));
  for (const value of ["a\0", "a\rb", "a\nb", "\u0100", Symbol()])
    rejects(() => valid.set("x", value), "invalid value");
  check(valid.get("x") === "", "failed set preserves state");
  rejects(() => new Headers([["x"]]), "short pair");
  rejects(() => new Headers([["x", "y", "z"]]), "long pair");
  rejects(() => new Headers(["xy"]), "primitive pair");
  rejects(() => new Headers(null), "null initializer");
  rejects(() => h.append("x"), "missing argument");
  rejects(() => h.get(), "missing name");
  rejects(() => h.forEach(null), "invalid callback");
  rejects(() => Headers.prototype.get.call({}, "x"), "receiver");
  rejects(() => h.entries().next.call({}), "iterator receiver");

  const live = new Headers({ a: "1", c: "3" });
  const it = live.entries();
  equal(it.next().value, ["a", "1"], "iterator first");
  live.set("b", "2");
  equal(it.next().value, ["b", "2"], "iterator insertion");
  live.set("c", "4");
  equal(it.next().value, ["c", "4"], "iterator replacement");
  check(it.next().done, "iterator exhausted");
  live.set("d", "5");
  equal(it.next().value, ["d", "5"], "iterator resumes after insertion");
  const row = live.entries().next().value;
  row[1] = "changed";
  check(live.get("a") === "1", "entry snapshot");

  const seen = [];
  const receiver = {};
  live.forEach(function (value, name, owner) {
    check(this === receiver && owner === live, "callback receiver and owner");
    seen.push([name, value]);
    if (name === "a") {
      live.delete("b");
      live.set("e", "6");
    }
  }, receiver);
  equal(seen, [["a", "1"], ["c", "4"], ["d", "5"], ["e", "6"]], "live forEach");
  check(Headers.prototype[Symbol.iterator] === Headers.prototype.entries, "iterator alias");
  check(Object.prototype.toString.call(h) === "[object Headers]", "interface tag");
  check(Object.prototype.toString.call(it) === "[object Headers Iterator]", "iterator tag");
  check(Headers.length === 0 && h.forEach.length === 1, "interface arity");

  output((failed ? "HEADERS FAIL " : "headers done: ") + checks + " checks, " + failed + " failed");
}
