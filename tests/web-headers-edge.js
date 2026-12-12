(() => {
  "use strict";
  const log = typeof print === "function" ? print : console.log.bind(console);
  let checks = 0, failed = 0;
  function equal(label, actual, expected) {
    ++checks;
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      ++failed;
      log(`HEADERS-EDGE FAIL ${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    }
  }
  function throws(label, fn) {
    let error;
    try { fn(); } catch (e) { error = e; }
    equal(label, error instanceof TypeError, true);
  }
  function test(label, fn) {
    try { fn(); } catch (e) {
      ++failed;
      log(`HEADERS-EDGE FAIL ${label}: ${e}`);
    }
  }

  test("conversion order", () => {
    const trace = [];
    const arg = s => ({ toString() { trace.push(s); return s; } });
    const h = new Headers();
    throws("invalid name", () => h.append(arg("bad name"), arg("value")));
    equal("convert both before validation", trace, ["bad name", "value"]);
    trace.length = 0;
    throws("non-ByteString name", () => h.set(arg("\u0100"), arg("unused")));
    equal("conversion stops at name", trace, ["\u0100"]);
    equal("failed conversions leave list empty", [...h], []);
  });

  test("iterator closing", () => {
    const trace = [];
    function* pair() {
      try { yield "x"; yield "\u0100"; trace.push("extra"); }
      finally { trace.push("inner"); }
    }
    function* init() {
      try { yield pair(); trace.push("next"); }
      finally { trace.push("outer"); }
    }
    throws("invalid ByteString", () => new Headers(init()));
    // Web IDL propagates the conversion exception without calling return().
    equal("stop at conversion failure", trace, []);
  });

  test("invalid pair", () => {
    const trace = [];
    function* init() {
      yield ["x", "a", { toString() { trace.push("third"); return "b"; } }];
      trace.push("next");
      yield ["y", "c"];
    }
    // Web IDL converts the entire sequence before Fetch checks pair lengths.
    throws("long pair", () => new Headers(init()));
    equal("finish sequence conversion", trace, ["third", "next"]);
    throws("short pair", () => new Headers([["x"]]));
  });

  test("reentrant conversion", () => {
    const h = new Headers([["x", "old"]]);
    h.append("x", { toString() { h.set("x", "inner"); return "outer"; } });
    equal("append sees mutation", h.get("x"), "inner, outer");
  });

  test("record", () => {
    const record = Object.create({ inherited: "no" });
    record.X = "first";
    record.x = "second";
    Object.defineProperty(record, "hidden", { value: "no" });
    equal("own enumerable keys in order", [...new Headers(record)], [["x", "first, second"]]);
    record[Symbol("key")] = "value";
    throws("enumerable symbol key", () => new Headers(record));
  });

  test("combining", () => {
    const h = new Headers([["x", ""], ["X", ""], ["x", "end"]]);
    equal("empty values retain separators", h.get("x"), ", , end");
    equal("iteration retains separators", [...h], [["x", ", , end"]]);
    // Node 24 may join Cookie with "; " instead of Fetch's generic ", ".
    h.append("Cookie", "a=1");
    h.append("cookie", "b=2");
    equal("cookie", h.get("cookie"), "a=1, b=2");
    h.append("Set-Cookie", "a=1");
    h.append("set-cookie", "b=2");
    equal("combined set-cookie lookup", h.get("set-cookie"), "a=1, b=2");
    equal("separate cookies", h.getSetCookie(), ["a=1", "b=2"]);
    equal("set-cookie iteration", [...h].filter(p => p[0] === "set-cookie"),
      [["set-cookie", "a=1"], ["set-cookie", "b=2"]]);
  });

  test("live forEach", () => {
    const h = new Headers({ a: "1", b: "2" }), receiver = {}, seen = [];
    h.forEach(function (value, key, owner) {
      seen.push([key, value, owner === h, this === receiver]);
      if (key === "a") { h.delete("b"); h.append("c", "3"); }
    }, receiver);
    equal("callback arguments and mutation", seen, [["a", "1", true, true], ["c", "3", true, true]]);
  });

  test("live iterator", () => {
    const h = new Headers({ a: "1" }), it = h.entries(), pair = it.next().value;
    pair[1] = "changed";
    equal("fresh retrieved pair", h.entries().next().value, ["a", "1"]);
    equal("exhausted", it.next().done, true);
    h.append("b", "2");
    const next = it.next();
    equal("resume after done", [next.done, next.value], [false, ["b", "2"]]);
  });

  log(`${failed ? "HEADERS-EDGE FAIL" : "headers-edge done"}: ${checks} checks, ${failed} failed`);
})();
