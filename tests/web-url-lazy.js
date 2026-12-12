"use strict";
(() => {
  let checks = 0, failed = 0;
  function check(ok, name) {
    ++checks;
    if (!ok) {
      ++failed;
      console.log("URL-LAZY FAIL " + name);
    }
  }
  function throwsTypeError(fn, name) {
    try { fn(); } catch (e) { check(e instanceof TypeError, name); return; }
    check(false, name);
  }
  try {
    const u = new URL("https://old.example/a?old=1");
    u.href = "https://example.com/b?discard=2";
    u.search = "?a=1&a=2&b=hello+world";
    u.pathname = "/next";
    u.hash = "#frag";
    u.port = "8443";
    check(u.href === "https://example.com:8443/next?a=1&a=2&b=hello+world#frag", "before access");
    const p = u.searchParams;
    check(p === u.searchParams, "stable identity");
    check(p.getAll("a").join(",") === "1,2" && p.get("b") === "hello world", "latest query");
    check(JSON.stringify([...p]) === '[["a","1"],["a","2"],["b","hello world"]]', "iteration");
    u.href = "https://other.example/path?x=3#h";
    check(u.searchParams === p && p.get("x") === "3" && !p.has("a"), "href updates params");
    u.search = "?y=4&y=5";
    check(p.toString() === "y=4&y=5" && !p.has("x"), "search updates params");
    u.hostname = "new.example";
    u.pathname = "/changed";
    u.hash = "#end";
    check(u.searchParams === p && p.toString() === "y=4&y=5", "other setters preserve params");
    p.set("y", "a b+c");
    p.append("z", "~");
    check(u.href === "https://new.example/changed?y=a+b%2Bc&z=%7E#end", "params update href");
    p.delete("y");
    p.delete("z");
    check(u.search === "" && u.href === "https://new.example/changed#end", "delete last pair");
    const empty = new URL("https://example.com/?#h");
    const ep = empty.searchParams;
    check(empty.href === "https://example.com/?#h" && ep.toString() === "", "empty query preserved");
    ep.sort();
    check(empty.href === "https://example.com/#h", "empty mutation clears delimiter");
    empty.search = "?";
    check(empty.searchParams === ep && empty.href === "https://example.com/?#h", "restore empty query");
    const encoded = new URL("https://example.com/?q=%2B+%20&bad=%FF%C3%28&raw=%zz");
    const e = encoded.searchParams;
    check(e.get("q") === "+  " && e.get("bad") === "\uFFFD\uFFFD(" && e.get("raw") === "%zz", "decode");
    check(encoded.search === "?q=%2B+%20&bad=%FF%C3%28&raw=%zz", "getter preserves encoding");
    e.append("k", "&=");
    check(encoded.search === "?q=%2B++&bad=%EF%BF%BD%EF%BF%BD%28&raw=%25zz&k=%26%3D", "serialize");
    const getter = Object.getOwnPropertyDescriptor(URL.prototype, "searchParams").get;
    const fresh = new URL("https://example.com/?live=1");
    let touched = false;
    function poison() { touched = true; throw new Error("unexpected property access"); }
    const fake = Object.create(URL.prototype);
    for (const target of [fake, fresh]) {
      for (const key of ["href", "search"]) Object.defineProperty(target, key, { get: poison });
    }
    throwsTypeError(() => getter.call(fake), "fake receiver");
    throwsTypeError(() => getter.call(Object.create(fresh)), "inherited receiver");
    throwsTypeError(() => getter.call(null), "null receiver");
    check(getter.call(fresh).get("live") === "1" && !touched, "branded getter ignores shadows");
    const Original = globalThis.URLSearchParams;
    const proto = Original.prototype;
    const keys = ["append", "set", "delete", "sort", "toString", Symbol.iterator];
    const saved = keys.map(key => Object.getOwnPropertyDescriptor(proto, key));
    const patched = new URL("https://example.com/?first=1");
    let list, initial;
    try {
      globalThis.URLSearchParams = poison;
      keys.forEach(key => Object.defineProperty(proto, key, { ...Object.getOwnPropertyDescriptor(proto, key), value: poison }));
      list = patched.searchParams;
      initial = list.get("first");
      patched.search = "?next=2";
      saved[0].value.call(list, "last", "3");
    } finally {
      keys.forEach((key, i) => Object.defineProperty(proto, key, saved[i]));
      globalThis.URLSearchParams = Original;
    }
    check(!touched && list instanceof Original && initial === "1", "intrinsic construction");
    check(list === patched.searchParams && list.toString() === "next=2&last=3" && patched.search === "?next=2&last=3", "patched prototypes");
  } catch (err) {
    check(false, "unexpected exception " + String(err));
  }
  console.log("url-lazy done: " + checks + " checks, " + failed + " failed");
})();
