// Phase 10.5: URL and URLSearchParams.
//
// The checks follow the Web Platform Tests for these APIs (url/), each
// transcribed by hand under the WPT subtest name, so tests/wpt/coverage.json
// can map each one (decision D29). WPT's generated families (the stripping
// setters, the form parser cases) are generated here the same way, in one
// check per family. The data-driven WPT files (urltestdata.json and the
// other JSON files) run in tests/web-url-data.js. Forge's own checks follow
// at the end. Cases transcribed from WPT are under WPT's 3-Clause BSD
// License (tests/wpt/LICENSE.md).
//
// Every failure prints a line starting with "URL FAIL"; the last line is
// "url done: <checks> checks, <failures> failed".

"use strict";

let checks = 0;
let failures = 0;

function fail(name, e) {
  failures++;
  console.log(`URL FAIL ${name}: ${e && e.message ? e.message : String(e)}`);
}

function test(name, body) {
  checks++;
  try {
    body();
  } catch (e) {
    fail(name, e);
  }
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

function assert_not_equals(actual, expected, what = "") {
  if (Object.is(actual, expected)) {
    throw new Error(`${what} got ${show(actual)}, expected something else`);
  }
}

function assert_true(value, what = "") {
  assert_equals(value, true, what);
}

function assert_false(value, what = "") {
  assert_equals(value, false, what);
}

function assert_array_equals(actual, expected, what = "") {
  if (actual.length !== expected.length) {
    throw new Error(`${what} length ${actual.length}, expected ${expected.length}`);
  }

  for (let i = 0; i < expected.length; i++) {
    assert_equals(actual[i], expected[i], `${what} [${i}]`);
  }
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

function assert_throws_exactly(value, body, what = "") {
  try {
    body();
  } catch (e) {
    assert_equals(e, value, what);
    return;
  }
  throw new Error(`${what} did not throw`);
}

function assert_throws_dom(name, body, what = "") {
  try {
    body();
  } catch (e) {
    if (!(e instanceof DOMException) || e.name !== name) {
      throw new Error(`${what} threw ${e && e.name} instead of ${name}`);
    }
    return;
  }
  throw new Error(`${what} did not throw`);
}

function assert_unreached(what) {
  throw new Error(`reached: ${what}`);
}

// ---------------------------------------------------------------------
// url/urlsearchparams-append.any.js
// ---------------------------------------------------------------------

test("Append same name", () => {
  var params = new URLSearchParams();
  params.append('a', 'b');
  assert_equals(params + '', 'a=b');
  params.append('a', 'b');
  assert_equals(params + '', 'a=b&a=b');
  params.append('a', 'c');
  assert_equals(params + '', 'a=b&a=b&a=c');
});

test("Append empty strings", () => {
  var params = new URLSearchParams();
  params.append('', '');
  assert_equals(params + '', '=');
  params.append('', '');
  assert_equals(params + '', '=&=');
});

test("Append null", () => {
  var params = new URLSearchParams();
  params.append(null, null);
  assert_equals(params + '', 'null=null');
  params.append(null, null);
  assert_equals(params + '', 'null=null&null=null');
});

test("Append multiple", () => {
  var params = new URLSearchParams();
  params.append('first', 1);
  params.append('second', 2);
  params.append('third', '');
  params.append('first', 10);
  assert_true(params.has('first'));
  assert_equals(params.get('first'), '1');
  assert_equals(params.get('second'), '2');
  assert_equals(params.get('third'), '');
  params.append('first', 10);
  assert_equals(params.get('first'), '1');
});

// ---------------------------------------------------------------------
// url/urlsearchparams-constructor.any.js
// ---------------------------------------------------------------------

test("Basic URLSearchParams construction", () => {
  var params = new URLSearchParams();
  assert_equals(params + '', '');
  params = new URLSearchParams('');
  assert_equals(params + '', '');
  params = new URLSearchParams('a=b');
  assert_equals(params + '', 'a=b');
  params = new URLSearchParams(params);
  assert_equals(params + '', 'a=b');
});

test("URLSearchParams constructor, no arguments", () => {
  var params = new URLSearchParams();
  assert_equals(params.toString(), "");
});

test("URLSearchParams constructor, remove leading \"?\"", () => {
  var params = new URLSearchParams("?a=b");
  assert_equals(params.toString(), "a=b");
});

test("URLSearchParams constructor, remove only one leading \"?\"", () => {
  var params = new URLSearchParams('??a=b');
  assert_equals(params.toString(), '%3Fa=b');
  params = new URLSearchParams('?');
  assert_equals(params.toString(), '');
  params = new URLSearchParams('??');
  assert_equals(params.toString(), '%3F=');
});

test("URLSearchParams constructor, DOMException as argument", () => {
  var params = new URLSearchParams(DOMException);
  assert_equals(params.toString(), "INDEX_SIZE_ERR=1&DOMSTRING_SIZE_ERR=2&HIERARCHY_REQUEST_ERR=3&WRONG_DOCUMENT_ERR=4&INVALID_CHARACTER_ERR=5&NO_DATA_ALLOWED_ERR=6&NO_MODIFICATION_ALLOWED_ERR=7&NOT_FOUND_ERR=8&NOT_SUPPORTED_ERR=9&INUSE_ATTRIBUTE_ERR=10&INVALID_STATE_ERR=11&SYNTAX_ERR=12&INVALID_MODIFICATION_ERR=13&NAMESPACE_ERR=14&INVALID_ACCESS_ERR=15&VALIDATION_ERR=16&TYPE_MISMATCH_ERR=17&SECURITY_ERR=18&NETWORK_ERR=19&ABORT_ERR=20&URL_MISMATCH_ERR=21&QUOTA_EXCEEDED_ERR=22&TIMEOUT_ERR=23&INVALID_NODE_TYPE_ERR=24&DATA_CLONE_ERR=25");
  assert_throws_js(TypeError, () => new URLSearchParams(DOMException.prototype),
                   "Constructing a URLSearchParams from DOMException.prototype should throw due to branding checks");
});

test("URLSearchParams constructor, empty string as argument", () => {
  var params = new URLSearchParams('');
  assert_true(params != null);
  assert_equals(Object.getPrototypeOf(params), URLSearchParams.prototype);
});

test("URLSearchParams constructor, {} as argument", () => {
  var params = new URLSearchParams({});
  assert_equals(params + '', "");
});

test("URLSearchParams constructor, string.", () => {
  var params = new URLSearchParams('a=b');
  assert_true(params.has('a'));
  assert_false(params.has('b'));

  params = new URLSearchParams('a=b&c');
  assert_true(params.has('a'));
  assert_true(params.has('c'));

  params = new URLSearchParams('&a&&& &&&&&a+b=& c&m%c3%b8%c3%b8');
  assert_true(params.has('a'));
  assert_true(params.has('a b'));
  assert_true(params.has(' '));
  assert_false(params.has('c'));
  assert_true(params.has(' c'));
  assert_true(params.has('m\u00f8\u00f8'));

  params = new URLSearchParams('id=0&value=%');
  assert_true(params.has('id'));
  assert_true(params.has('value'));
  assert_equals(params.get('id'), '0');
  assert_equals(params.get('value'), '%');

  params = new URLSearchParams('b=%2sf%2a');
  assert_true(params.has('b'));
  assert_equals(params.get('b'), '%2sf*');

  params = new URLSearchParams('b=%2%2af%2a');
  assert_true(params.has('b'));
  assert_equals(params.get('b'), '%2*f*');

  params = new URLSearchParams('b=%%2a');
  assert_true(params.has('b'));
  assert_equals(params.get('b'), '%*');
});

test("URLSearchParams constructor, object.", () => {
  var seed = new URLSearchParams('a=b&c=d');
  var params = new URLSearchParams(seed);
  assert_equals(params.get('a'), 'b');
  assert_equals(params.get('c'), 'd');
  assert_false(params.has('d'));
  seed.append('e', 'f');
  assert_false(params.has('e'));
  params.append('g', 'h');
  assert_false(seed.has('g'));
});

test("Parse +", () => {
  var params = new URLSearchParams('a=b+c');
  assert_equals(params.get('a'), 'b c');
  params = new URLSearchParams('a+b=c');
  assert_equals(params.get('a b'), 'c');
});

test("Parse encoded +", () => {
  const testValue = '+15555555555';
  const params = new URLSearchParams();
  params.set('query', testValue);
  var newParams = new URLSearchParams(params.toString());
  assert_equals(params.toString(), 'query=%2B15555555555');
  assert_equals(params.get('query'), testValue);
  assert_equals(newParams.get('query'), testValue);
});

test("Parse %2B", () => {
  var params = new URLSearchParams('a=b%2Bc');
  assert_equals(params.get('a'), 'b+c');
  params = new URLSearchParams('a%2Bb=c');
  assert_equals(params.get('a+b'), 'c');
});

test("Parse =", () => {
  var params = new URLSearchParams('=');
  assert_true(params.has(''));
  assert_equals(params.get(''), '');
  assert_equals(params.toString(), '=');
});

test("Parse space", () => {
  var params = new URLSearchParams('a=b c');
  assert_equals(params.get('a'), 'b c');
  params = new URLSearchParams('a b=c');
  assert_equals(params.get('a b'), 'c');
});

test("Parse %20", () => {
  var params = new URLSearchParams('a=b%20c');
  assert_equals(params.get('a'), 'b c');
  params = new URLSearchParams('a%20b=c');
  assert_equals(params.get('a b'), 'c');
});

test("Parse \\0", () => {
  var params = new URLSearchParams('a=b\0c');
  assert_equals(params.get('a'), 'b\0c');
  params = new URLSearchParams('a\0b=c');
  assert_equals(params.get('a\0b'), 'c');
});

test("Parse %00", () => {
  var params = new URLSearchParams('a=b%00c');
  assert_equals(params.get('a'), 'b\0c');
  params = new URLSearchParams('a%00b=c');
  assert_equals(params.get('a\0b'), 'c');
});

test("Parse \u2384", () => {
  var params = new URLSearchParams('a=b\u2384');
  assert_equals(params.get('a'), 'b\u2384');
  params = new URLSearchParams('a\u2384b=c');
  assert_equals(params.get('a\u2384b'), 'c');
});

test("Parse %e2%8e%84", () => {
  var params = new URLSearchParams('a=b%e2%8e%84');
  assert_equals(params.get('a'), 'b\u2384');
  params = new URLSearchParams('a%e2%8e%84b=c');
  assert_equals(params.get('a\u2384b'), 'c');
});

test("Parse \uD83D\uDCA9", () => {
  var params = new URLSearchParams('a=b\uD83D\uDCA9c');
  assert_equals(params.get('a'), 'b\uD83D\uDCA9c');
  params = new URLSearchParams('a\uD83D\uDCA9b=c');
  assert_equals(params.get('a\uD83D\uDCA9b'), 'c');
});

test("Parse %f0%9f%92%a9", () => {
  var params = new URLSearchParams('a=b%f0%9f%92%a9c');
  assert_equals(params.get('a'), 'b\uD83D\uDCA9c');
  params = new URLSearchParams('a%f0%9f%92%a9b=c');
  assert_equals(params.get('a\uD83D\uDCA9b'), 'c');
});

test("Constructor with sequence of sequences of strings", () => {
  var params = new URLSearchParams([]);
  assert_true(params != null);
  params = new URLSearchParams([['a', 'b'], ['c', 'd']]);
  assert_equals(params.get("a"), "b");
  assert_equals(params.get("c"), "d");
  assert_throws_js(TypeError, function() { new URLSearchParams([[1]]); });
  assert_throws_js(TypeError, function() { new URLSearchParams([[1, 2, 3]]); });
});

test("Constructor with sequence of sequences of non-strings", () => {
  var params = new URLSearchParams([[1, 2], ['a', 'b']]);
  assert_equals(params.toString(), '1=2&a=b');
});

test("Constructor with record of non-strings, in property order", () => {
  var params = new URLSearchParams({1: 2, 'a': 'b'});
  assert_equals(params.toString(), '1=2&a=b');
  params = new URLSearchParams({false: true, 0: 'foo'});
  assert_equals(params.toString(), '0=foo&false=true');
});

const constructCases = [
  ["Construct with object with +", {"+": "%C2"}, [["+", "%C2"]]],
  ["Construct with object with two keys", {c: "x", a: "?"}, [["c", "x"], ["a", "?"]]],
  ["Construct with array with two keys", [["c", "x"], ["a", "?"]], [["c", "x"], ["a", "?"]]],
  ["Construct with 2 unpaired surrogates (no trailing)", {"\uD835x": "1", "xx": "2", "\uD83Dx": "3"}, [["\uFFFDx", "3"], ["xx", "2"]]],
  ["Construct with 3 unpaired surrogates (no leading)", {"x\uDC53": "1", "x\uDC5C": "2", "x\uDC65": "3"}, [["x\uFFFD", "3"]]],
  ["Construct with object with NULL, non-ASCII, and surrogate keys", {"a\0b": "42", "c\uD83D": "23", "d\u1234": "foo"}, [["a\0b", "42"], ["c\uFFFD", "23"], ["d\u1234", "foo"]]],
];

for (const [name, input, output] of constructCases) {
  test(name, () => {
    let params = new URLSearchParams(input), i = 0;
    for (let param of params) {
      assert_array_equals(param, output[i]);
      i++;
    }
    assert_equals(i, output.length);
  });
}

test("Custom [Symbol.iterator]", () => {
  var params = new URLSearchParams();
  params[Symbol.iterator] = function *() {
    yield ["a", "b"];
  };
  let params2 = new URLSearchParams(params);
  assert_equals(params2.get("a"), "b");
});

// ---------------------------------------------------------------------
// url/urlsearchparams-delete.any.js
// ---------------------------------------------------------------------

test("Delete basics", () => {
  var params = new URLSearchParams('a=b&c=d');
  params.delete('a');
  assert_equals(params + '', 'c=d');
  params = new URLSearchParams('a=a&b=b&a=a&c=c');
  params.delete('a');
  assert_equals(params + '', 'b=b&c=c');
  params = new URLSearchParams('a=a&=&b=b&c=c');
  params.delete('');
  assert_equals(params + '', 'a=a&b=b&c=c');
  params = new URLSearchParams('a=a&null=null&b=b');
  params.delete(null);
  assert_equals(params + '', 'a=a&b=b');
  params = new URLSearchParams('a=a&undefined=undefined&b=b');
  params.delete(undefined);
  assert_equals(params + '', 'a=a&b=b');
});

test("Deleting appended multiple", () => {
  var params = new URLSearchParams();
  params.append('first', 1);
  assert_true(params.has('first'));
  assert_equals(params.get('first'), '1');
  params.delete('first');
  assert_false(params.has('first'));
  params.append('first', 1);
  params.append('first', 10);
  params.delete('first');
  assert_false(params.has('first'));
});

test("Deleting all params removes ? from URL", () => {
  var url = new URL('http://example.com/?param1&param2');
  url.searchParams.delete('param1');
  url.searchParams.delete('param2');
  assert_equals(url.href, 'http://example.com/');
  assert_equals(url.search, '');
});

test("Removing non-existent param removes ? from URL", () => {
  var url = new URL('http://example.com/?');
  url.searchParams.delete('param1');
  assert_equals(url.href, 'http://example.com/');
  assert_equals(url.search, '');
});

test("Changing the query of a URL with an opaque path with trailing spaces", () => {
  const url = new URL('data:space    ?test');
  assert_true(url.searchParams.has('test'));
  url.searchParams.delete('test');
  assert_false(url.searchParams.has('test'));
  assert_equals(url.search, '');
  assert_equals(url.pathname, 'space   %20');
  assert_equals(url.href, 'data:space   %20');
});

test("Changing the query of a URL with an opaque path with trailing spaces and a fragment", () => {
  const url = new URL('data:space    ?test#test');
  url.searchParams.delete('test');
  assert_equals(url.search, '');
  assert_equals(url.pathname, 'space   %20');
  assert_equals(url.href, 'data:space   %20#test');
});

test("Two-argument delete()", () => {
  const params = new URLSearchParams();
  params.append('a', 'b');
  params.append('a', 'c');
  params.append('a', 'd');
  params.delete('a', 'c');
  assert_equals(params.toString(), 'a=b&a=d');
});

test("Two-argument delete() respects undefined as second arg", () => {
  const params = new URLSearchParams();
  params.append('a', 'b');
  params.append('a', 'c');
  params.append('b', 'c');
  params.append('b', 'd');
  params.delete('b', 'c');
  params.delete('a', undefined);
  assert_equals(params.toString(), 'b=d');
});

// ---------------------------------------------------------------------
// url/urlsearchparams-foreach.any.js
// ---------------------------------------------------------------------

test("ForEach Check", () => {
  var params = new URLSearchParams('a=1&b=2&c=3');
  var keys = [];
  var values = [];
  params.forEach(function(value, key) {
    keys.push(key);
    values.push(value);
  });
  assert_array_equals(keys, ['a', 'b', 'c']);
  assert_array_equals(values, ['1', '2', '3']);
});

test("For-of Check", () => {
  let a = new URL("http://a.b/c?a=1&b=2&c=3&d=4");
  let b = a.searchParams;
  var c = [];
  for (const i of b) {
    a.search = "x=1&y=2&z=3";
    c.push(i);
  }
  assert_array_equals(c[0], ["a", "1"]);
  assert_array_equals(c[1], ["y", "2"]);
  assert_array_equals(c[2], ["z", "3"]);
});

test("empty", () => {
  let a = new URL("http://a.b/c");
  let b = a.searchParams;
  for (const i of b) {
    assert_unreached(i);
  }
});

test("delete next param during iteration", () => {
  const url = new URL("http://localhost/query?param0=0&param1=1&param2=2");
  const searchParams = url.searchParams;
  const seen = [];
  for (const param of searchParams) {
    if (param[0] === 'param0') {
      searchParams.delete('param1');
    }
    seen.push(param);
  }
  assert_array_equals(seen[0], ["param0", "0"]);
  assert_array_equals(seen[1], ["param2", "2"]);
});

test("delete current param during iteration", () => {
  const url = new URL("http://localhost/query?param0=0&param1=1&param2=2");
  const searchParams = url.searchParams;
  const seen = [];
  for (const param of searchParams) {
    if (param[0] === 'param0') {
      searchParams.delete('param0');
    } else {
      seen.push(param);
    }
  }
  assert_array_equals(seen[0], ["param2", "2"]);
});

test("delete every param seen during iteration", () => {
  const url = new URL("http://localhost/query?param0=0&param1=1&param2=2");
  const searchParams = url.searchParams;
  const seen = [];
  for (const param of searchParams) {
    seen.push(param[0]);
    searchParams.delete(param[0]);
  }
  assert_array_equals(seen, ["param0", "param2"]);
  assert_equals(String(searchParams), "param1=1");
});

test("keys(), values() and entries()", () => {
  const params = new URLSearchParams('a=1&b=2&c=3');
  assert_array_equals([...params.keys()], ['a', 'b', 'c']);
  assert_array_equals([...params.values()], ['1', '2', '3']);
  const entries = [...params.entries()];
  assert_equals(entries.length, 3);
  assert_array_equals(entries[0], ['a', '1']);
  assert_array_equals(entries[1], ['b', '2']);
  assert_array_equals(entries[2], ['c', '3']);
});

test("ForEach passes the URLSearchParams object", () => {
  const params = new URLSearchParams('a=1');
  let calls = 0;
  params.forEach(function(value, key, object) {
    calls++;
    assert_equals(object, params);
  });
  assert_equals(calls, 1);
});

// ---------------------------------------------------------------------
// url/urlsearchparams-get.any.js, -getall, -has, -set, -size
// ---------------------------------------------------------------------

test("Get basics", () => {
  var params = new URLSearchParams('a=b&c=d');
  assert_equals(params.get('a'), 'b');
  assert_equals(params.get('c'), 'd');
  assert_equals(params.get('e'), null);
  params = new URLSearchParams('a=b&c=d&a=e');
  assert_equals(params.get('a'), 'b');
  params = new URLSearchParams('=b&c=d');
  assert_equals(params.get(''), 'b');
  params = new URLSearchParams('a=&c=d&a=e');
  assert_equals(params.get('a'), '');
});

test("More get() basics", () => {
  var params = new URLSearchParams('first=second&third&&');
  assert_true(params != null);
  assert_true(params.has('first'));
  assert_equals(params.get('first'), 'second');
  assert_equals(params.get('third'), '');
  assert_equals(params.get('fourth'), null);
});

test("getAll() basics", () => {
  var params = new URLSearchParams('a=b&c=d');
  assert_array_equals(params.getAll('a'), ['b']);
  assert_array_equals(params.getAll('c'), ['d']);
  assert_array_equals(params.getAll('e'), []);
  params = new URLSearchParams('a=b&c=d&a=e');
  assert_array_equals(params.getAll('a'), ['b', 'e']);
  params = new URLSearchParams('=b&c=d');
  assert_array_equals(params.getAll(''), ['b']);
  params = new URLSearchParams('a=&c=d&a=e');
  assert_array_equals(params.getAll('a'), ['', 'e']);
});

test("getAll() multiples", () => {
  var params = new URLSearchParams('a=1&a=2&a=3&a');
  assert_true(params.has('a'));
  var matches = params.getAll('a');
  assert_true(matches && matches.length == 4);
  assert_array_equals(matches, ['1', '2', '3', '']);
  params.set('a', 'one');
  assert_equals(params.get('a'), 'one');
  matches = params.getAll('a');
  assert_true(matches && matches.length == 1);
  assert_array_equals(matches, ['one']);
});

test("Has basics", () => {
  var params = new URLSearchParams('a=b&c=d');
  assert_true(params.has('a'));
  assert_true(params.has('c'));
  assert_false(params.has('e'));
  params = new URLSearchParams('a=b&c=d&a=e');
  assert_true(params.has('a'));
  params = new URLSearchParams('=b&c=d');
  assert_true(params.has(''));
  params = new URLSearchParams('null=a');
  assert_true(params.has(null));
});

test("has() following delete()", () => {
  var params = new URLSearchParams('a=b&c=d&&');
  params.append('first', 1);
  params.append('first', 2);
  assert_true(params.has('a'));
  assert_true(params.has('c'));
  assert_true(params.has('first'));
  assert_false(params.has('d'));
  params.delete('first');
  assert_false(params.has('first'));
});

test("Two-argument has()", () => {
  const params = new URLSearchParams("a=b&a=d&c&e&");
  assert_true(params.has('a', 'b'));
  assert_false(params.has('a', 'c'));
  assert_true(params.has('a', 'd'));
  assert_true(params.has('e', ''));
  params.append('first', null);
  assert_false(params.has('first', ''));
  assert_true(params.has('first', 'null'));
  params.delete('a', 'b');
  assert_true(params.has('a', 'd'));
});

test("Two-argument has() respects undefined as second arg", () => {
  const params = new URLSearchParams("a=b&a=d&c&e&");
  assert_true(params.has('a', 'b'));
  assert_false(params.has('a', 'c'));
  assert_true(params.has('a', 'd'));
  assert_true(params.has('a', undefined));
});

test("Set basics", () => {
  var params = new URLSearchParams('a=b&c=d');
  params.set('a', 'B');
  assert_equals(params + '', 'a=B&c=d');
  params = new URLSearchParams('a=b&c=d&a=e');
  params.set('a', 'B');
  assert_equals(params + '', 'a=B&c=d');
  params.set('e', 'f');
  assert_equals(params + '', 'a=B&c=d&e=f');
});

test("URLSearchParams.set", () => {
  var params = new URLSearchParams('a=1&a=2&a=3');
  assert_true(params.has('a'));
  assert_equals(params.get('a'), '1');
  params.set('first', 4);
  assert_true(params.has('a'));
  assert_equals(params.get('a'), '1');
  params.set('a', 4);
  assert_true(params.has('a'));
  assert_equals(params.get('a'), '4');
});

test("URLSearchParams's size and deletion", () => {
  const params = new URLSearchParams("a=1&b=2&a=3");
  assert_equals(params.size, 3);
  params.delete("a");
  assert_equals(params.size, 1);
});

test("URLSearchParams's size and addition", () => {
  const params = new URLSearchParams("a=1&b=2&a=3");
  assert_equals(params.size, 3);
  params.append("b", "4");
  assert_equals(params.size, 4);
});

test("URLSearchParams's size when obtained from a URL", () => {
  const url = new URL("http://localhost/query?a=1&b=2&a=3");
  assert_equals(url.searchParams.size, 3);
  url.searchParams.delete("a");
  assert_equals(url.searchParams.size, 1);
  url.searchParams.append("b", 4);
  assert_equals(url.searchParams.size, 2);
});

test("URLSearchParams's size when obtained from a URL and using .search", () => {
  const url = new URL("http://localhost/query?a=1&b=2&a=3");
  assert_equals(url.searchParams.size, 3);
  url.search = "?";
  assert_equals(url.searchParams.size, 0);
});

// ---------------------------------------------------------------------
// url/urlsearchparams-sort.any.js
// ---------------------------------------------------------------------

const sortCases = [
  ["z=b&a=b&z=a&a=a", [["a", "b"], ["a", "a"], ["z", "b"], ["z", "a"]]],
  ["\uFFFD=x&\uFFFC&\uFFFD=a", [["\uFFFC", ""], ["\uFFFD", "x"], ["\uFFFD", "a"]]],
  ["\uFB03&\uD83C\uDF08", [["\uD83C\uDF08", ""], ["\uFB03", ""]]],
  ["\u00E9&e\uFFFD&e\u0301", [["e\u0301", ""], ["e\uFFFD", ""], ["\u00E9", ""]]],
  ["z=z&a=a&z=y&a=b&z=x&a=c&z=w&a=d&z=v&a=e&z=u&a=f&z=t&a=g", [["a", "a"], ["a", "b"], ["a", "c"], ["a", "d"], ["a", "e"], ["a", "f"], ["a", "g"], ["z", "z"], ["z", "y"], ["z", "x"], ["z", "w"], ["z", "v"], ["z", "u"], ["z", "t"]]],
  ["bbb&bb&aaa&aa=x&aa=y", [["aa", "x"], ["aa", "y"], ["aaa", ""], ["bb", ""], ["bbb", ""]]],
  ["z=z&=f&=t&=x", [["", "f"], ["", "t"], ["", "x"], ["z", "z"]]],
  ["a\uD83C\uDF08&a\uD83D\uDCA9", [["a\uD83C\uDF08", ""], ["a\uD83D\uDCA9", ""]]],
];

// WPT names these cases "Parse and sort: " + input and "URL parse and
// sort: " + input; each family is one check here.
test("Parse and sort (every case)", () => {
  for (const [input, output] of sortCases) {
    let params = new URLSearchParams(input), i = 0;
    params.sort();
    for (let param of params) {
      assert_array_equals(param, output[i], `Parse and sort: ${input}`);
      i++;
    }
    assert_equals(i, output.length, `Parse and sort: ${input}`);
  }
});

test("URL parse and sort (every case)", () => {
  for (const [input, output] of sortCases) {
    let url = new URL("?" + input, "https://example/");
    url.searchParams.sort();
    let params = new URLSearchParams(url.search), i = 0;
    for (let param of params) {
      assert_array_equals(param, output[i], `URL parse and sort: ${input}`);
      i++;
    }
    assert_equals(i, output.length, `URL parse and sort: ${input}`);
  }
});

test("Sorting non-existent params removes ? from URL", () => {
  const url = new URL("http://example.com/?");
  url.searchParams.sort();
  assert_equals(url.href, "http://example.com/");
  assert_equals(url.search, "");
});

// ---------------------------------------------------------------------
// url/urlsearchparams-stringifier.any.js
// ---------------------------------------------------------------------

test("Serialize space", () => {
  var params = new URLSearchParams();
  params.append('a', 'b c');
  assert_equals(params + '', 'a=b+c');
  params.delete('a');
  params.append('a b', 'c');
  assert_equals(params + '', 'a+b=c');
});

test("Serialize empty value", () => {
  var params = new URLSearchParams();
  params.append('a', '');
  assert_equals(params + '', 'a=');
  params.append('a', '');
  assert_equals(params + '', 'a=&a=');
  params.append('', 'b');
  assert_equals(params + '', 'a=&a=&=b');
  params.append('', '');
  assert_equals(params + '', 'a=&a=&=b&=');
  params.append('', '');
  assert_equals(params + '', 'a=&a=&=b&=&=');
});

test("Serialize empty name", () => {
  var params = new URLSearchParams();
  params.append('', 'b');
  assert_equals(params + '', '=b');
  params.append('', 'b');
  assert_equals(params + '', '=b&=b');
});

test("Serialize empty name and value", () => {
  var params = new URLSearchParams();
  params.append('', '');
  assert_equals(params + '', '=');
  params.append('', '');
  assert_equals(params + '', '=&=');
});

test("Serialize +", () => {
  var params = new URLSearchParams();
  params.append('a', 'b+c');
  assert_equals(params + '', 'a=b%2Bc');
  params.delete('a');
  params.append('a+b', 'c');
  assert_equals(params + '', 'a%2Bb=c');
});

test("Serialize =", () => {
  var params = new URLSearchParams();
  params.append('=', 'a');
  assert_equals(params + '', '%3D=a');
  params.append('b', '=');
  assert_equals(params + '', '%3D=a&b=%3D');
});

test("Serialize &", () => {
  var params = new URLSearchParams();
  params.append('&', 'a');
  assert_equals(params + '', '%26=a');
  params.append('b', '&');
  assert_equals(params + '', '%26=a&b=%26');
});

test("Serialize *-._", () => {
  var params = new URLSearchParams();
  params.append('a', '*-._');
  assert_equals(params + '', 'a=*-._');
  params.delete('a');
  params.append('*-._', 'c');
  assert_equals(params + '', '*-._=c');
});

test("Serialize %", () => {
  var params = new URLSearchParams();
  params.append('a', 'b%c');
  assert_equals(params + '', 'a=b%25c');
  params.delete('a');
  params.append('a%b', 'c');
  assert_equals(params + '', 'a%25b=c');
  params = new URLSearchParams('id=0&value=%');
  assert_equals(params + '', 'id=0&value=%25');
});

test("Serialize \\0", () => {
  var params = new URLSearchParams();
  params.append('a', 'b\0c');
  assert_equals(params + '', 'a=b%00c');
  params.delete('a');
  params.append('a\0b', 'c');
  assert_equals(params + '', 'a%00b=c');
});

test("Serialize \uD83D\uDCA9", () => {
  var params = new URLSearchParams();
  params.append('a', 'b\uD83D\uDCA9c');
  assert_equals(params + '', 'a=b%F0%9F%92%A9c');
  params.delete('a');
  params.append('a\uD83D\uDCA9b', 'c');
  assert_equals(params + '', 'a%F0%9F%92%A9b=c');
});

test("URLSearchParams.toString", () => {
  var params;
  params = new URLSearchParams('a=b&c=d&&e&&');
  assert_equals(params.toString(), 'a=b&c=d&e=');
  params = new URLSearchParams('a = b &a=b&c=d%20');
  assert_equals(params.toString(), 'a+=+b+&a=b&c=d+');
  params = new URLSearchParams('a=&a=b');
  assert_equals(params.toString(), 'a=&a=b');
  params = new URLSearchParams('b=%2sf%2a');
  assert_equals(params.toString(), 'b=%252sf*');
  params = new URLSearchParams('b=%2%2af%2a');
  assert_equals(params.toString(), 'b=%252*f*');
  params = new URLSearchParams('b=%%2a');
  assert_equals(params.toString(), 'b=%25*');
});

test("URLSearchParams connected to URL", () => {
  const url = new URL('http://www.example.com/?a=b,c');
  const params = url.searchParams;
  assert_equals(url.toString(), 'http://www.example.com/?a=b,c');
  assert_equals(params.toString(), 'a=b%2Cc');
  params.append('x', 'y');
  assert_equals(url.toString(), 'http://www.example.com/?a=b%2Cc&x=y');
  assert_equals(params.toString(), 'a=b%2Cc&x=y');
});

test("URLSearchParams must not do newline normalization", () => {
  const url = new URL('http://www.example.com/');
  const params = url.searchParams;
  params.append('a\nb', 'c\rd');
  params.append('e\n\rf', 'g\r\nh');
  assert_equals(params.toString(), "a%0Ab=c%0Dd&e%0A%0Df=g%0D%0Ah");
});

test("Serialize U+0000 to U+00FF", () => {
  for (let i = 0; i <= 0xFF; i++) {
    const c = String.fromCodePoint(i);
    let expected;
    if (c === ' ') {
      expected = '+';
    } else if (/[*\-._0-9A-Za-z]/.test(c)) {
      expected = c;
    } else {
      expected = Array.from(new TextEncoder().encode(c),
                            (b) => '%' + b.toString(16).toUpperCase().padStart(2, '0')).join('');
    }
    const params = new URLSearchParams();
    params.append(c, c);
    assert_equals(params.toString(), `${expected}=${expected}`,
                  `U+${i.toString(16).toUpperCase().padStart(4, '0')}`);
  }
});

// ---------------------------------------------------------------------
// url/url-searchparams.any.js
// ---------------------------------------------------------------------

function bURL(url, base) {
  return new URL(url, base || "about:blank");
}

test("URL.searchParams getter", () => {
  var url = bURL('http://example.org/?a=b');
  assert_true("searchParams" in url);
  var searchParams = url.searchParams;
  assert_equals(url.searchParams, searchParams, 'Object identity should hold.');
});

test("URL.searchParams updating, clearing", () => {
  var url = bURL('http://example.org/?a=b');
  assert_true("searchParams" in url);
  var searchParams = url.searchParams;
  assert_equals(searchParams.toString(), 'a=b');
  searchParams.set('a', 'b');
  assert_equals(url.searchParams.toString(), 'a=b');
  assert_equals(url.search, '?a=b');
  url.search = '';
  assert_equals(url.searchParams.toString(), '');
  assert_equals(url.search, '');
  assert_equals(searchParams.toString(), '');
});

test("URL.searchParams setter, invalid values", () => {
  var urlString = 'http://example.org';
  var url = bURL(urlString);
  assert_throws_js(TypeError, function() { url.searchParams = new URLSearchParams(urlString); });
});

test("URL.searchParams and URL.search setters, update propagation", () => {
  var url = bURL('http://example.org/file?a=b&c=d');
  assert_true("searchParams" in url);
  var searchParams = url.searchParams;
  assert_equals(url.search, '?a=b&c=d');
  assert_equals(searchParams.toString(), 'a=b&c=d');
  url.search = 'e=f&g=h';
  assert_equals(url.search, '?e=f&g=h');
  assert_equals(searchParams.toString(), 'e=f&g=h');
  url.search = '?e=f&g=h';
  assert_equals(url.search, '?e=f&g=h');
  assert_equals(searchParams.toString(), 'e=f&g=h');
  searchParams.append('i', ' j ');
  assert_equals(url.search, '?e=f&g=h&i=+j+');
  assert_equals(url.searchParams.toString(), 'e=f&g=h&i=+j+');
  assert_equals(searchParams.get('i'), ' j ');
  searchParams.set('e', 'updated');
  assert_equals(url.search, '?e=updated&g=h&i=+j+');
  assert_equals(searchParams.get('e'), 'updated');
  var url2 = bURL('http://example.org/file??a=b&c=d');
  assert_equals(url2.search, '??a=b&c=d');
  assert_equals(url2.searchParams.toString(), '%3Fa=b&c=d');
  url2.href = 'http://example.org/file??a=b';
  assert_equals(url2.search, '??a=b');
  assert_equals(url2.searchParams.toString(), '%3Fa=b');
});

// ---------------------------------------------------------------------
// url/url-tojson.any.js, url-statics-canparse.any.js,
// url-statics-parse.any.js
// ---------------------------------------------------------------------

// url-tojson.any.js's only subtest has no name: testharness.js names it
// after the file's title, "url-tojson".
test("url-tojson", () => {
  const a = new URL("https://example.com/");
  assert_equals(JSON.stringify(a), "\"https://example.com/\"");
});

const canParseCases = [
  ["URL.canParse(undefined, undefined)", undefined, undefined, false],
  ["URL.canParse(aaa:b, undefined)", "aaa:b", undefined, true],
  ["URL.canParse(undefined, aaa:b)", undefined, "aaa:b", false],
  ["URL.canParse(undefined, https://test:test/)", undefined, "https://test:test/", false],
  ["URL.canParse(aaa:/b, undefined)", "aaa:/b", undefined, true],
  ["URL.canParse(undefined, aaa:/b)", undefined, "aaa:/b", true],
  ["URL.canParse(https://test:test, undefined)", "https://test:test", undefined, false],
  ["URL.canParse(a, https://b/)", "a", "https://b/", true],
];

for (const [name, url, base, expected] of canParseCases) {
  test(name, () => {
    assert_equals(URL.canParse(url, base), expected);
  });
}

const parseCases = [
  ["URL.parse(undefined, undefined)", undefined, undefined, false],
  ["URL.parse(aaa:b, undefined)", "aaa:b", undefined, true],
  ["URL.parse(undefined, aaa:b)", undefined, "aaa:b", false],
  ["URL.parse(aaa:/b, undefined)", "aaa:/b", undefined, true],
  ["URL.parse(undefined, aaa:/b)", undefined, "aaa:/b", true],
  ["URL.parse(https://test:test, undefined)", "https://test:test", undefined, false],
  ["URL.parse(a, https://b/)", "a", "https://b/", true],
];

for (const [name, url, base, expected] of parseCases) {
  test(name, () => {
    if (expected == false) {
      assert_equals(URL.parse(url, base), null);
    } else {
      assert_equals(URL.parse(url, base).href, new URL(url, base).href);
    }
  });
}

test("URL.parse() should return a unique object", () => {
  assert_not_equals(URL.parse("https://example/"), URL.parse("https://example/"));
});

// ---------------------------------------------------------------------
// url/historical.any.js (the parts that apply outside a browser)
// ---------------------------------------------------------------------

test("Setting URL's href attribute and base URLs", () => {
  var url = new URL("./foo", "http://www.example.org");
  assert_equals(url.href, "http://www.example.org/foo");
  assert_throws_js(TypeError, function() {
    url.href = "./bar";
  });
});

test("URL.domainToASCII should be undefined", () => {
  assert_equals(URL.domainToASCII, undefined);
});

test("URL.domainToUnicode should be undefined", () => {
  assert_equals(URL.domainToUnicode, undefined);
});

test("URL: no structured serialize/deserialize support", () => {
  assert_throws_dom("DataCloneError", () => self.structuredClone(new URL("about:blank")));
});

test("URLSearchParams: no structured serialize/deserialize support", () => {
  assert_throws_dom("DataCloneError", () => self.structuredClone(new URLSearchParams()));
});

test("Constructor only takes strings", () => {
  const url = new URL("about:blank");
  url.toString = () => { throw 1; };
  assert_throws_exactly(1, () => new URL(url), "url argument");
  assert_throws_exactly(1, () => new URL("about:blank", url), "base argument");
});

// ---------------------------------------------------------------------
// url/url-setters-lone-surrogates.any.js
// ---------------------------------------------------------------------

const loneSurrogateCases = [
  ["pathname", "\uDC01\uD802a", { href: "http://example.net/%EF%BF%BD%EF%BF%BDa", pathname: "/%EF%BF%BD%EF%BF%BDa" }],
  ["search", "\uDC01\uD802a", { href: "http://example.net/?%EF%BF%BD%EF%BF%BDa", search: "?%EF%BF%BD%EF%BF%BDa" }],
  ["hash", "\uDC01\uD802a", { href: "http://example.net/#%EF%BF%BD%EF%BF%BDa", hash: "#%EF%BF%BD%EF%BF%BDa" }],
  ["host", "exa\uDC01\uD802mple.com", { href: "http://example.net/", host: "example.net" }],
  ["hostname", "exa\uDC01\uD802mple.com", { href: "http://example.net/", hostname: "example.net" }],
];

const loneSurrogateNames = [
  "Setting pathname to a value with lone surrogates",
  "Setting search to a value with lone surrogates",
  "Setting hash to a value with lone surrogates",
  "Setting host to a value with lone surrogates",
  "Setting hostname to a value with lone surrogates",
];

for (let n = 0; n < loneSurrogateCases.length; n++) {
  const [property, newValue, expected] = loneSurrogateCases[n];
  test(loneSurrogateNames[n], () => {
    const url = new URL('http://example.net/');
    url[property] = newValue;
    for (const [key, value] of Object.entries(expected)) {
      assert_equals(url[key], value, key);
    }
  });
}

// ---------------------------------------------------------------------
// url/url-setters-stripping.any.js: every generated case, under its WPT
// name, in one check per family.
// ---------------------------------------------------------------------

function urlString({ scheme = "https", username = "username", password = "password", host = "host",
                     port = "8000", pathname = "path", search = "query", hash = "fragment" }) {
  return `${scheme}://${username}:${password}@${host}:${port}/${pathname}?${search}#${hash}`;
}

function urlRecord(scheme) {
  return new URL(urlString({ scheme }));
}

// family name -> function(scheme, i, cpString, cpReference) running its
// cases (each throws with the WPT subtest name on failure).
const strippingFamilies = {};

function strippingCase(name, body) {
  try {
    body();
  } catch (e) {
    throw new Error(`${name}: ${e.message}`);
  }
}

strippingFamilies["Setting protocol with leading ${cpReference} (${scheme}:)"] = (scheme, i, cpString, cpReference) => {
  strippingCase(`Setting protocol with leading ${cpReference} (${scheme}:)`, () => {
    const stripped = i === 0x09 || i === 0x0A || i === 0x0D;
    const expected = scheme === "https" ? (stripped ? "http" : "https") : (stripped ? "wpt--" : "wpt++");
    const url = urlRecord(scheme);
    url.protocol = String.fromCodePoint(i) + (scheme === "https" ? "http" : "wpt--");
    assert_equals(url.protocol, expected + ":", "property");
    assert_equals(url.href, urlString({ scheme: expected }), "href");
  });
};

strippingFamilies["Setting protocol with ${cpReference} before inserted colon (${scheme}:)"] = (scheme, i, cpString, cpReference) => {
  strippingCase(`Setting protocol with ${cpReference} before inserted colon (${scheme}:)`, () => {
    const stripped = i === 0x09 || i === 0x0A || i === 0x0D;
    const expected = scheme === "https" ? (stripped ? "http" : "https") : (stripped ? "wpt--" : "wpt++");
    const url = urlRecord(scheme);
    url.protocol = (scheme === "https" ? "http" : "wpt--") + String.fromCodePoint(i);
    assert_equals(url.protocol, expected + ":", "property");
    assert_equals(url.href, urlString({ scheme: expected }), "href");
  });
};

strippingFamilies["Setting ${property} with ${type} ${cpReference} (${scheme}:)"] = (scheme, i, cpString, cpReference) => {
  // username and password: no stripping.
  for (const property of ["username", "password"]) {
    for (const [type, expected, input] of [
      ["leading", encodeURIComponent(cpString) + "test", String.fromCodePoint(i) + "test"],
      ["middle", "te" + encodeURIComponent(cpString) + "st", "te" + String.fromCodePoint(i) + "st"],
      ["trailing", "test" + encodeURIComponent(cpString), "test" + String.fromCodePoint(i)],
    ]) {
      strippingCase(`Setting ${property} with ${type} ${cpReference} (${scheme}:)`, () => {
        const url = urlRecord(scheme);
        url[property] = input;
        assert_equals(url[property], expected, "property");
        assert_equals(url.href, urlString({ scheme, [property]: expected }), "href");
      });
    }
  }

  // pathname, search and hash.
  const stripped = i === 0x09 || i === 0x0A || i === 0x0D;
  for (const [property, separator] of [["pathname", "/"], ["search", "?"], ["hash", "#"]]) {
    for (const [type, expectedPart, input] of [
      ["leading", encodeURIComponent(cpString) + "test", String.fromCodePoint(i) + "test"],
      ["middle", "te" + encodeURIComponent(cpString) + "st", "te" + String.fromCodePoint(i) + "st"],
      ["trailing", "test" + encodeURIComponent(cpString), "test" + String.fromCodePoint(i)],
    ]) {
      strippingCase(`Setting ${property} with ${type} ${cpReference} (${scheme}:)`, () => {
        const expected = stripped ? "test" : expectedPart;
        const url = urlRecord(scheme);
        url[property] = input;
        assert_equals(url[property], separator + expected, "property");
        assert_equals(url.href, urlString({ scheme, [property]: expected }), "href");
      });
    }
  }
};

for (const property of ["host", "hostname"]) {
  strippingFamilies[`Setting ${property} with \${type} \${cpReference} (\${scheme}:)`] = (scheme, i, cpString, cpReference) => {
    const stripped = i === 0x09 || i === 0x0A || i === 0x0D;
    for (const [type, expectedPart, input] of [
      ["leading", (scheme === "https" ? cpString : encodeURIComponent(cpString)) + "test", String.fromCodePoint(i) + "test"],
      ["middle", "te" + (scheme === "https" ? cpString : encodeURIComponent(cpString)) + "st", "te" + String.fromCodePoint(i) + "st"],
      ["trailing", "test" + (scheme === "https" ? cpString : encodeURIComponent(cpString)), "test" + String.fromCodePoint(i)],
    ]) {
      strippingCase(`Setting ${property} with ${type} ${cpReference} (${scheme}:)`, () => {
        const expected = i === 0x00 || (scheme === "https" && i === 0x1F) ? "host" : stripped ? "test" : expectedPart;
        const url = urlRecord(scheme);
        url[property] = input;
        assert_equals(url[property], property === "host" ? expected + ":8000" : expected, "property");
        assert_equals(url.href, urlString({ scheme, host: expected }), "href");
      });
    }
  };
}

strippingFamilies["Setting port with leading ${cpReference} (${scheme}:)"] = (scheme, i, cpString, cpReference) => {
  strippingCase(`Setting port with leading ${cpReference} (${scheme}:)`, () => {
    const stripped = i === 0x09 || i === 0x0A || i === 0x0D;
    const expected = stripped ? "9000" : "8000";
    const url = urlRecord(scheme);
    url.port = String.fromCodePoint(i) + "9000";
    assert_equals(url.port, expected, "property");
    assert_equals(url.href, urlString({ scheme, port: expected }), "href");
  });
};

strippingFamilies["Setting port with middle ${cpReference} (${scheme}:)"] = (scheme, i, cpString, cpReference) => {
  strippingCase(`Setting port with middle ${cpReference} (${scheme}:)`, () => {
    const stripped = i === 0x09 || i === 0x0A || i === 0x0D;
    const expected = stripped ? "9000" : "90";
    const url = urlRecord(scheme);
    url.port = "90" + String.fromCodePoint(i) + "00";
    assert_equals(url.port, expected, "property");
    assert_equals(url.href, urlString({ scheme, port: expected }), "href");
  });
};

strippingFamilies["Setting port with trailing ${cpReference} (${scheme}:)"] = (scheme, i, cpString, cpReference) => {
  strippingCase(`Setting port with trailing ${cpReference} (${scheme}:)`, () => {
    const url = urlRecord(scheme);
    url.port = "9000" + String.fromCodePoint(i);
    assert_equals(url.port, "9000", "property");
    assert_equals(url.href, urlString({ scheme, port: "9000" }), "href");
  });
};

strippingFamilies["Setting search with ${type} ${cpReference} updates ${searchParamsFirst ? \"previously obtained \" : \"\"}searchParams (${scheme}:)"] = (scheme, i, cpString, cpReference) => {
  const stripped = i === 0x09 || i === 0x0A || i === 0x0D;
  for (const [type, input] of [
    ["leading", String.fromCodePoint(i) + "test"],
    ["middle", "te" + String.fromCodePoint(i) + "st"],
    ["trailing", "test" + String.fromCodePoint(i)],
  ]) {
    for (const searchParamsFirst of [false, true]) {
      strippingCase(`Setting search with ${type} ${cpReference} updates ${searchParamsFirst ? "previously obtained " : ""}searchParams (${scheme}:)`, () => {
        const expected = stripped ? "test" : input;
        const url = urlRecord(scheme);
        if (searchParamsFirst) {
          url.searchParams;
        }
        url.search = input;
        assert_array_equals([...url.searchParams.keys()], [expected], "keys");
        assert_array_equals([...url.searchParams.values()], [""], "values");
      });
    }
  }
};

// One check per family, named as in tests/wpt/coverage.json.
const strippingCheckNames = {
  "Setting protocol with leading ${cpReference} (${scheme}:)": "stripping: protocol with leading code point",
  "Setting protocol with ${cpReference} before inserted colon (${scheme}:)": "stripping: protocol before inserted colon",
  "Setting ${property} with ${type} ${cpReference} (${scheme}:)": "stripping: username, password, pathname, search, hash",
  "Setting host with ${type} ${cpReference} (${scheme}:)": "stripping: host",
  "Setting hostname with ${type} ${cpReference} (${scheme}:)": "stripping: hostname",
  "Setting port with leading ${cpReference} (${scheme}:)": "stripping: port with leading code point",
  "Setting port with middle ${cpReference} (${scheme}:)": "stripping: port with middle code point",
  "Setting port with trailing ${cpReference} (${scheme}:)": "stripping: port with trailing code point",
  "Setting search with ${type} ${cpReference} updates ${searchParamsFirst ? \"previously obtained \" : \"\"}searchParams (${scheme}:)": "stripping: search updates searchParams",
};

for (const family of Object.keys(strippingFamilies)) {
  test(strippingCheckNames[family], () => {
    for (const scheme of ["https", "wpt++"]) {
      for (let i = 0; i < 0x20; i++) {
        const stripped = i === 0x09 || i === 0x0A || i === 0x0D;
        if (i !== 0 && i !== 0x1F && !stripped) {
          continue;
        }
        const cpString = String.fromCodePoint(i);
        const cpReference = "U+" + i.toString(16).toUpperCase().padStart(4, "0");
        strippingFamilies[family](scheme, i, cpString, cpReference);
      }
    }
  });
}

// ---------------------------------------------------------------------
// url/urlencoded-parser.any.js (URLSearchParams and both Fetch bodies)
// ---------------------------------------------------------------------

const formCases = [
  ["test", [["test", ""]]],
  ["\uFEFFtest=\uFEFF", [["\uFEFFtest", "\uFEFF"]]],
  ["%EF%BB%BFtest=%EF%BB%BF", [["\uFEFFtest", "\uFEFF"]]],
  ["%EF%BF%BF=%EF%BF%BF", [["\uFFFF", "\uFFFF"]]],
  ["%FE%FF", [["\uFFFD\uFFFD", ""]]],
  ["%FF%FE", [["\uFFFD\uFFFD", ""]]],
  ["\u2020&\u2020=x", [["\u2020", ""], ["\u2020", "x"]]],
  ["%C2", [["\uFFFD", ""]]],
  ["%C2x", [["\uFFFDx", ""]]],
  ["_charset_=windows-1252&test=%C2x", [["_charset_", "windows-1252"], ["test", "\uFFFDx"]]],
  ["", []],
  ["a", [["a", ""]]],
  ["a=b", [["a", "b"]]],
  ["a=", [["a", ""]]],
  ["=b", [["", "b"]]],
  ["&", []],
  ["&a", [["a", ""]]],
  ["a&", [["a", ""]]],
  ["a&a", [["a", ""], ["a", ""]]],
  ["a&b&c", [["a", ""], ["b", ""], ["c", ""]]],
  ["a=b&c=d", [["a", "b"], ["c", "d"]]],
  ["a=b&c=d&", [["a", "b"], ["c", "d"]]],
  ["&&&a=b&&&&c=d&", [["a", "b"], ["c", "d"]]],
  ["a=a&a=b&a=c", [["a", "a"], ["a", "b"], ["a", "c"]]],
  ["a==a", [["a", "=a"]]],
  ["a=a+b+c+d", [["a", "a b c d"]]],
  ["%=a", [["%", "a"]]],
  ["%a=a", [["%a", "a"]]],
  ["%a_=a", [["%a_", "a"]]],
  ["%61=a", [["a", "a"]]],
  ["%61+%4d%4D=", [["a MM", ""]]],
  ["id=0&value=%", [["id", "0"], ["value", "%"]]],
  ["b=%2sf%2a", [["b", "%2sf*"]]],
  ["b=%2%2af%2a", [["b", "%2*f*"]]],
  ["b=%%2a", [["b", "%*"]]],
];

test("URLSearchParams constructor, FormData.", () => {
  const fields = new FormData();
  fields.append("a", "b");
  fields.append("c", "d");
  const params = new URLSearchParams(fields);
  assert_equals(params.get("a"), "b");
  assert_equals(params.get("c"), "d");
  assert_false(params.has("d"));
});

async function testFormBodies(name, create) {
  checks++;
  try {
    for (const [input, expected] of formCases) {
      const fields = await create(input).formData();
      let index = 0;
      for (const pair of fields) {
        assert_array_equals(pair, expected[index++], input);
      }
      assert_equals(index, expected.length, input);
    }
  } catch (error) {
    fail(name, error);
  }
}

await testFormBodies("request.formData() with input: (every case)", body =>
  new Request("about:blank", { method: "LADIDA", body,
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=windows-1252" } }));
await testFormBodies("response.formData() with input: (every case)", body =>
  new Response(body, {
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=shift_jis" } }));

test("URLSearchParams constructed with: (every case)", () => {
  for (const [input, output] of formCases) {
    let sp = new URLSearchParams(input), i = 0;
    for (let item of sp) {
      assert_array_equals(item, output[i], `URLSearchParams constructed with: ${input}`);
      i++;
    }
    assert_equals(i, output.length, `URLSearchParams constructed with: ${input}`);
  }
});

// ---------------------------------------------------------------------
// Forge's own checks
// ---------------------------------------------------------------------

test("URL and URLSearchParams interface shape", () => {
  assert_equals(typeof URL, "function");
  assert_equals(URL.length, 1);
  assert_equals(URLSearchParams.length, 0);
  assert_equals(Object.prototype.toString.call(new URL("https://h/")), "[object URL]");
  assert_equals(Object.prototype.toString.call(new URLSearchParams()), "[object URLSearchParams]");
  const desc = Object.getOwnPropertyDescriptor(globalThis, "URL");
  assert_true(desc.writable && desc.configurable && !desc.enumerable, "global property");
  for (const name of ["href", "origin", "protocol", "username", "password", "host", "hostname", "port",
                      "pathname", "search", "searchParams", "hash"]) {
    const d = Object.getOwnPropertyDescriptor(URL.prototype, name);
    assert_true(d.enumerable && d.configurable && typeof d.get === "function", name);
    assert_equals(typeof d.set, name === "origin" || name === "searchParams" ? "undefined" : "function", name);
  }
  assert_true(Object.getOwnPropertyDescriptor(URL, "canParse").enumerable, "static canParse");
  assert_equals(URLSearchParams.prototype[Symbol.iterator], URLSearchParams.prototype.entries);
  assert_false(Object.getOwnPropertyDescriptor(URLSearchParams.prototype, Symbol.iterator).enumerable);
});

test("URLSearchParams iterator objects", () => {
  const it = new URLSearchParams("a=1").keys();
  const proto = Object.getPrototypeOf(it);
  assert_equals(Object.prototype.toString.call(it), "[object URLSearchParams Iterator]");
  assert_equals(Object.getPrototypeOf(proto), Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())));
  assert_true(Object.getOwnPropertyDescriptor(proto, "next").enumerable, "next is enumerable");
  assert_throws_js(TypeError, () => proto.next.call({}), "next on another object");
  assert_equals(it.next().value, "a");
  assert_true(it.next().done);
});

test("brand checks", () => {
  const getter = Object.getOwnPropertyDescriptor(URL.prototype, "href").get;
  assert_throws_js(TypeError, () => getter.call({}), "href getter");
  assert_throws_js(TypeError, () => URLSearchParams.prototype.get.call(new URL("https://h/"), "a"), "get");
  assert_throws_js(TypeError, () => URL.prototype.toString.call(new URLSearchParams()), "toString");
  assert_throws_js(TypeError, () => new URL(), "no argument");
  assert_throws_js(TypeError, () => new URLSearchParams().append("a"), "append with one argument");
  assert_throws_js(TypeError, () => URL("https://h/"), "called without new");
});

test("subclasses", () => {
  class MyURL extends URL {
    extra() { return this.host; }
  }
  const u = new MyURL("https://example.com:8080/");
  assert_equals(u.extra(), "example.com:8080");
  assert_true(u instanceof URL);
  class MyParams extends URLSearchParams {}
  const p = new MyParams("a=1");
  assert_equals(p.get("a"), "1");
  assert_equals(Object.getPrototypeOf(p), MyParams.prototype);
});

test("setters keep the URL and its searchParams in step", () => {
  const url = new URL("https://user:pass@example.com:8080/a/b?x=1#frag");
  const params = url.searchParams;
  url.protocol = "http";
  url.username = "u v";
  url.password = "";
  url.hostname = "EXAMPLE.org";
  url.port = "80";
  url.pathname = "/c/./d/../e";
  url.hash = "";
  assert_equals(url.href, "http://u%20v@example.org/c/e?x=1");
  url.href = "https://h/?k=v";
  assert_equals(params.get("k"), "v");
  params.set("k", "w x");
  assert_equals(url.href, "https://h/?k=w+x");
  url.search = "";
  assert_equals(params.size, 0);
  assert_throws_js(TypeError, () => { url.href = "not a url"; }, "invalid href");
  assert_equals(url.href, "https://h/", "unchanged after a failed href set");
});

test("hosts: IDNA, IPv4 and IPv6", () => {
  assert_equals(new URL("https://B\u00FCcher.example/").host, "xn--bcher-kva.example");
  assert_equals(new URL("https://0x7f.1/").host, "127.0.0.1");
  assert_equals(new URL("https://[0:0:0:0:0:FFFF:7F00:1]/").host, "[::ffff:7f00:1]");
  assert_equals(new URL("https://\uFF21.com/").host, "a.com");
  assert_throws_js(TypeError, () => new URL("https://xn--a\u00E9.com/"), "non-ASCII xn-- label");
  assert_throws_js(TypeError, () => new URL("https://a\u200D.com/"), "a lone ZWJ");
  assert_throws_js(TypeError, () => new URL("https://1.2.3.256/"), "an IPv4 part too big");
});

test("origins", () => {
  assert_equals(new URL("blob:https://example.com:443/uuid").origin, "https://example.com");
  assert_equals(new URL("file:///C:/x").origin, "null");
  assert_equals(new URL("ws://h:81/").origin, "ws://h:81");
  assert_equals(new URL("sc://h/").origin, "null");
});

test("changing the built-ins does not change URL", () => {
  const savedPush = Array.prototype.push;
  const savedSlice = String.prototype.slice;
  const savedIterator = Array.prototype[Symbol.iterator];
  let called = false;
  Array.prototype.push = function () { called = true; };
  String.prototype.slice = function () { called = true; return ""; };
  Array.prototype[Symbol.iterator] = function () { called = true; return savedIterator.call(this); };
  Object.defineProperty(Object.prototype, "name", {
    set() { called = true; }, get() { return undefined; }, configurable: true,
  });
  let href;
  let entries;
  try {
    const url = new URL("https://h/?b=2&a=1");
    url.searchParams.sort();
    url.searchParams.append("c", "3");
    url.search = "?x=1";
    href = url.href;
    entries = url.searchParams.getAll("x");
  } finally {
    delete Object.prototype.name;
    Array.prototype.push = savedPush;
    String.prototype.slice = savedSlice;
    Array.prototype[Symbol.iterator] = savedIterator;
  }
  assert_equals(called, false, "no user code ran");
  assert_equals(href, "https://h/?x=1");
  assert_equals(entries.length, 1);
});

test("large inputs", () => {
  const many = new URLSearchParams();
  for (let i = 0; i < 20000; i++) {
    many.append(`k${(i * 7919) % 20000}`, String(i));
  }
  many.sort();
  assert_equals(many.size, 20000);
  const keys = [...many.keys()];
  for (let i = 1; i < keys.length; i++) {
    assert_true(keys[i - 1] <= keys[i], "sorted");
  }
  const longPath = "/" + "a/".repeat(50000);
  assert_equals(new URL(longPath, "https://h").pathname.length, longPath.length);
  // A Punycode label over Forge's limit (runtime/Idna.h) is refused.
  assert_throws_js(TypeError, () => new URL("https://" + "\u00E9".repeat(1100) + "/"), "long label");
});

console.log(`url done: ${checks} checks, ${failures} failed`);

if (failures > 0) {
  Forge.exitCode = 1;
}
