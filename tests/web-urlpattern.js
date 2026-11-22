// Phase 10.5.2: URLPattern.
//
// The checks follow the Web Platform Tests for URLPattern (urlpattern/),
// transcribed by hand under the WPT subtest names so tests/wpt/coverage.json
// can map each one (decision D29). The data-driven cases
// (urlpatterntestdata.json) run in tests/web-urlpattern-data.js. Forge's
// own checks follow. Cases transcribed from WPT are under WPT's 3-Clause
// BSD License (tests/wpt/LICENSE.md).
//
// Every failure prints a line starting with "URLPATTERN FAIL"; the last
// line is "urlpattern done: <checks> checks, <failures> failed".

"use strict";

let checks = 0;
let failures = 0;

function test(name, body) {
  checks++;
  try {
    body();
  } catch (e) {
    failures++;
    console.log(`URLPATTERN FAIL ${name}: ${e && e.message ? e.message : String(e)}`);
  }
}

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

function assert_throws_js(type, body, what = "") {
  try {
    body();
  } catch (e) {
    if (!(e instanceof type)) {
      throw new Error(`${what} threw ${e && e.name} instead of ${type.name}`);
    }
    return;
  }
  throw new Error(`${what} did not throw`);
}

// ---------------------------------------------------------------------
// urlpattern/urlpattern-constructor.any.js
// ---------------------------------------------------------------------

test("Test unclosed token", () => {
  assert_throws_js(TypeError, () => { new URLPattern(new URL('https://example.org/%(')); });
  assert_throws_js(TypeError, () => { new URLPattern(new URL('https://example.org/%((')); });
  assert_throws_js(TypeError, () => { new URLPattern('(\\'); });
});

test("Test constructor with undefined", () => {
  new URLPattern(undefined, undefined);
});

// ---------------------------------------------------------------------
// urlpattern/urlpattern-hasregexpgroups.any.js
// (resources/urlpattern-hasregexpgroups-tests.js; its one subtest has an
// empty name)
// ---------------------------------------------------------------------

test("hasRegExpGroups (the unnamed WPT subtest)", () => {
  assert_true('hasRegExpGroups' in URLPattern.prototype, "hasRegExpGroups is not implemented");
  assert_false(new URLPattern({}).hasRegExpGroups, "match-everything pattern");
  for (let component of ['protocol', 'username', 'password', 'hostname', 'port', 'pathname', 'search', 'hash']) {
    assert_false(new URLPattern({[component]: '*'}).hasRegExpGroups, `wildcard in ${component}`);
    assert_false(new URLPattern({[component]: ':foo'}).hasRegExpGroups, `segment wildcard  in ${component}`);
    assert_false(new URLPattern({[component]: ':foo?'}).hasRegExpGroups, `optional segment wildcard  in ${component}`);
    assert_true(new URLPattern({[component]: ':foo(hi)'}).hasRegExpGroups, `named regexp group in ${component}`);
    assert_true(new URLPattern({[component]: '(hi)'}).hasRegExpGroups, `anonymous regexp group in ${component}`);
    if (component !== 'protocol' && component !== 'port') {
      assert_false(new URLPattern({[component]: 'a-{:hello}-z-*-a'}).hasRegExpGroups, `wildcards mixed in with fixed text and wildcards in ${component}`);
      assert_true(new URLPattern({[component]: 'a-(hi)-z-(lo)-a'}).hasRegExpGroups, `regexp groups mixed in with fixed text and wildcards in ${component}`);
    }
  }
  assert_false(new URLPattern({pathname: '/a/:foo/:baz?/b/*'}).hasRegExpGroups, "complex pathname with no regexp");
  assert_true(new URLPattern({pathname: '/a/:foo/:baz([a-z]+)?/b/*'}).hasRegExpGroups, "complex pathname with regexp");
});

// ---------------------------------------------------------------------
// urlpattern/urlpattern-empty-regexp-group.html (no document needed)
// ---------------------------------------------------------------------

test("URLPattern rejects an empty regexp group '()' with a TypeError", () => {
  assert_throws_js(TypeError, () => { new URLPattern({ pathname: '()' }); });
});

test("URLPattern accepts a non-empty regexp group '(a)'", () => {
  new URLPattern({ pathname: '(a)' });
});

// ---------------------------------------------------------------------
// Forge's own checks
// ---------------------------------------------------------------------

test("URLPattern interface shape", () => {
  assert_equals(typeof URLPattern, "function");
  assert_equals(URLPattern.length, 0);
  assert_equals(Object.prototype.toString.call(new URLPattern()), "[object URLPattern]");
  for (const name of ["protocol", "username", "password", "hostname", "port", "pathname", "search", "hash",
                      "hasRegExpGroups"]) {
    const d = Object.getOwnPropertyDescriptor(URLPattern.prototype, name);
    assert_true(d.enumerable && d.configurable && typeof d.get === "function" && d.set === undefined, name);
  }
  for (const name of ["test", "exec"]) {
    assert_true(Object.getOwnPropertyDescriptor(URLPattern.prototype, name).enumerable, name);
  }
  const desc = Object.getOwnPropertyDescriptor(globalThis, "URLPattern");
  assert_true(desc.writable && desc.configurable && !desc.enumerable, "global property");
});

test("brand checks and argument handling", () => {
  const getter = Object.getOwnPropertyDescriptor(URLPattern.prototype, "pathname").get;
  assert_throws_js(TypeError, () => getter.call({}), "pathname getter");
  assert_throws_js(TypeError, () => URLPattern.prototype.test.call(new URL("https://h/")), "test");
  assert_throws_js(TypeError, () => URLPattern("https://h/*"), "called without new");
  assert_throws_js(TypeError, () => new URLPattern("/relative"), "a relative string without a base URL");
  assert_throws_js(TypeError, () => new URLPattern({ pathname: "/x" }, "https://h/"), "an init with a base URL");
  assert_throws_js(TypeError, () => new URLPattern({}).test({ pathname: "/" }, "https://h/"), "test(init, base)");
  assert_throws_js(TypeError, () => new URLPattern({ pathname: ":a/:a" }), "duplicate group name");
  assert_throws_js(TypeError, () => new URLPattern({ pathname: "/(a" }), "unbalanced group");
  assert_throws_js(TypeError, () => new URLPattern({ pathname: "/([)" }), "a regexp the engine refuses");
  assert_throws_js(TypeError, () => new URLPattern({ baseURL: "not a url" }), "invalid baseURL");
});

test("matching and groups", () => {
  // A "?" right after "*" or a group is a modifier, so the pathname ends
  // in fixed text here.
  const pattern = new URLPattern("https://:sub.example.com/books/:id(\\d+)/view?q=*#:frag?");
  assert_equals(pattern.hostname, ":sub.example.com");
  assert_equals(pattern.pathname, "/books/:id(\\d+)/view");
  const result = pattern.exec("https://shop.example.com/books/42/view?q=x#top");
  assert_equals(result.hostname.groups.sub, "shop");
  assert_equals(result.pathname.groups.id, "42");
  assert_equals(new URLPattern({ pathname: "/files{/:rest}*" }).exec({ pathname: "/files/a/b" }).pathname.groups.rest,
                "a/b", "a repeated group");
  assert_equals(result.search.groups["0"], "x");
  assert_equals(result.hash.groups.frag, "top");
  assert_equals(Object.keys(result).join(), "hash,hostname,inputs,password,pathname,port,protocol,search,username");
  assert_equals(result.inputs.length, 1);
  assert_equals(pattern.exec("https://shop.example.com/books/x"), null);
  assert_false(pattern.test("https://example.com/books/1"), "no subdomain");
  const relative = new URLPattern("/items/:id", "https://example.com");
  assert_true(relative.test("https://example.com/items/7"));
  assert_true(relative.test({ pathname: "/items/7", baseURL: "https://example.com" }));
  assert_equals(relative.exec("/items/7", "https://example.com").inputs.length, 2, "string and base");
  assert_false(relative.test("https://example.com/other/7"));
  assert_equals(new URLPattern({ pathname: "/:name" }).exec({ pathname: "/a" }).pathname.groups.name, "a");
  assert_equals(new URLPattern({ pathname: "/__proto__/:__proto__" }).exec({ pathname: "/__proto__/x" })
    .pathname.groups.__proto__, "x", "a group named __proto__ is a plain property");
});

test("ignoreCase", () => {
  const pattern = new URLPattern({ pathname: "/Books/:id" }, { ignoreCase: true });
  assert_true(pattern.test({ pathname: "/BOOKS/1" }));
  assert_false(new URLPattern({ pathname: "/Books/:id" }).test({ pathname: "/BOOKS/1" }));
  const withBase = new URLPattern("/a", "https://h", { ignoreCase: true });
  assert_true(withBase.test("https://h/A"));
});

test("canonicalization of pattern text", () => {
  assert_equals(new URLPattern({ hostname: "EXAMPLE.com" }).hostname, "example.com");
  assert_equals(new URLPattern({ hostname: "b\u00FCcher.example" }).hostname, "xn--bcher-kva.example");
  assert_equals(new URLPattern({ pathname: "/caf\u00E9" }).pathname, "/caf%C3%A9");
  assert_equals(new URLPattern({ protocol: "HTTPS" }).protocol, "https");
  assert_equals(new URLPattern({ protocol: "https", port: "443" }).port, "");
  assert_equals(new URLPattern({ hostname: "[\\:\\:AB]" }).hostname, "[\\:\\:ab]", "IPv6, colons escaped");
  assert_throws_js(TypeError, () => new URLPattern({ protocol: "ht tp" }), "invalid protocol text");
  assert_throws_js(TypeError, () => new URLPattern({ port: "99999" }), "port out of range");
});

test("changing the built-ins does not change URLPattern", () => {
  const savedExec = RegExp.prototype.exec;
  const savedPush = Array.prototype.push;
  const savedSlice = String.prototype.slice;
  let called = false;
  RegExp.prototype.exec = function () { called = true; return null; };
  Array.prototype.push = function () { called = true; };
  String.prototype.slice = function () { called = true; return ""; };
  Object.defineProperty(Object.prototype, "id", {
    set() { called = true; }, get() { return undefined; }, configurable: true,
  });
  let result;
  try {
    const pattern = new URLPattern("https://example.com/:id");
    result = pattern.exec("https://example.com/7");
  } finally {
    delete Object.prototype.id;
    RegExp.prototype.exec = savedExec;
    Array.prototype.push = savedPush;
    String.prototype.slice = savedSlice;
  }
  assert_equals(called, false, "no user code ran");
  assert_equals(Object.getOwnPropertyDescriptor(result.pathname.groups, "id").value, "7");
});

test("structured clone refuses URLPattern", () => {
  try {
    structuredClone(new URLPattern());
  } catch (e) {
    assert_equals(e.name, "DataCloneError");
    return;
  }
  throw new Error("did not throw");
});

console.log(`urlpattern done: ${checks} checks, ${failures} failed`);

if (failures > 0) {
  Forge.exitCode = 1;
}
