// Phase 10.5: the data-driven Web Platform Tests for URL, through the API.
//
// WPT's url/url-constructor.any.js, url-origin.any.js, url-setters.any.js,
// IdnaTestV2.any.js, IdnaTestV2-removed.any.js and toascii.window.js run
// every case of a JSON data file. Forge vendors those files unchanged in
// tests/wpt/url/resources (decision D29: WPT data is read as data, no WPT
// code runs) and this script runs the same checks as those test files, by
// hand: one check per WPT file, which names every failing case by its WPT
// subtest name. runtime/UrlTest.cpp runs the same data against the C++
// parser directly.
//
// Usage: forge --allow-read=<tests/wpt/url/resources> web-url-data.js <that folder>
//
// Every failure prints a line starting with "URL DATA FAIL"; the last line
// is "url data done: <checks> checks, <cases> cases, <failures> failed".

"use strict";

const folder = Forge.args[0];
let checks = 0;
let cases = 0;
let failures = 0;
let skipped = 0;

function load(name) {
  const separator = folder.includes("\\") ? "\\" : "/";
  return JSON.parse(fs.readFileSync(`${folder}${separator}${name}`, "utf8"));
}

// One check: `body(fail)` runs the cases, calling fail(subtest, message)
// for each one that does not pass.
function check(name, body) {
  checks++;
  let failed = 0;

  try {
    body((subtest, message) => {
      failed++;
      if (failed <= 20) {
        console.log(`URL DATA FAIL ${name}: ${subtest}: ${message}`);
      }
    });
  } catch (e) {
    failed++;
    console.log(`URL DATA FAIL ${name}: ${e && e.message ? e.message : String(e)}`);
  }

  failures += failed;
}

function show(value) {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

const urlTests = load("urltestdata.json").concat(load("urltestdata-javascript-only.json"));

// url/url-constructor.any.js
check("url-constructor: every case of urltestdata.json and urltestdata-javascript-only.json", (fail) => {
  for (const expected of urlTests) {
    if (typeof expected === "string") {
      continue;
    }

    cases++;
    const base = expected.base !== null ? expected.base : undefined;
    const subtest = `Parsing: <${expected.input}> ${base ? "against <" + base + ">" : "without base"}`;

    if (expected.failure) {
      try {
        new URL(expected.input, base);
        fail(subtest, "did not throw");
      } catch (e) {
        if (!(e instanceof TypeError)) {
          fail(subtest, `threw ${e && e.name}`);
        }
      }
      continue;
    }

    let url;

    try {
      url = new URL(expected.input, base);
    } catch (e) {
      fail(subtest, `threw ${e && e.name}`);
      continue;
    }

    for (const key of ["href", "protocol", "username", "password", "host", "hostname", "port",
                       "pathname", "search", "hash"]) {
      if (url[key] !== expected[key]) {
        fail(subtest, `${key} is ${show(url[key])}, expected ${show(expected[key])}`);
      }
    }

    if ("searchParams" in expected) {
      if (!("searchParams" in url) || url.searchParams.toString() !== expected.searchParams) {
        fail(subtest, `searchParams is ${show(url.searchParams.toString())}`);
      }
    }
  }
});

// url/url-origin.any.js
check("url-origin: every case with an origin", (fail) => {
  for (const expected of urlTests) {
    if (typeof expected === "string" || !("origin" in expected)) {
      continue;
    }

    cases++;
    const base = expected.base !== null ? expected.base : undefined;
    const subtest = `Origin parsing: <${expected.input}> ${base ? "against <" + base + ">" : "without base"}`;

    try {
      const url = new URL(expected.input, base);

      if (url.origin !== expected.origin) {
        fail(subtest, `origin is ${show(url.origin)}, expected ${show(expected.origin)}`);
      }
    } catch (e) {
      fail(subtest, `threw ${e && e.name}`);
    }
  }
});

// url/url-setters.any.js
check("url-setters: every case of setters_tests.json", (fail) => {
  const allTestCases = load("setters_tests.json");

  for (const [propertyToBeSet, testCases] of Object.entries(allTestCases)) {
    if (propertyToBeSet === "comment") {
      continue;
    }

    for (const testCase of testCases) {
      cases++;
      const name = `Setting <${testCase.href}>.${propertyToBeSet} = '${testCase.new_value}'${
        testCase.comment ? ` ${testCase.comment}` : ""}`;
      const subtest = `URL: ${name}`;

      try {
        const url = new URL(testCase.href);
        url[propertyToBeSet] = testCase.new_value;

        for (const [property, expectedValue] of Object.entries(testCase.expected)) {
          if (url[property] !== expectedValue) {
            fail(subtest, `${property} is ${show(url[property])}, expected ${show(expectedValue)}`);
          }
        }
      } catch (e) {
        fail(subtest, `threw ${e && e.name}: ${e && e.message}`);
      }
    }
  }
});

// IdnaTestV2.json at the pinned WPT commit comes from a newer Unicode than
// the engine's (17.0.0): these inputs contain code points that are
// unassigned, so disallowed, in Unicode 17.0.0. Forge follows the engine's
// version (runtime/Ucd.h); runtime/UrlTest.cpp skips the same cases.
function newerUnicode(input) {
  return input.includes("\u{3F8CD}") || input.includes("\u{3E8AC}");
}

function runIdna(file, fail) {
  for (const idnaTest of load(file)) {
    if (typeof idnaTest === "string" || idnaTest.input === "") {
      continue;
    }

    if (idnaTest.output !== null && newerUnicode(idnaTest.input)) {
      skipped++;
      continue;
    }

    cases++;
    const subtest = `ToASCII("${idnaTest.input}")${idnaTest.comment ? " " + idnaTest.comment : ""}`;

    if (idnaTest.output === null) {
      try {
        new URL(`https://${idnaTest.input}/x`);
        fail(subtest, "did not throw");
      } catch (e) {
        if (!(e instanceof TypeError)) {
          fail(subtest, `threw ${e && e.name}`);
        }
      }
      continue;
    }

    try {
      const url = new URL(`https://${idnaTest.input}/x`);

      if (url.host !== idnaTest.output || url.hostname !== idnaTest.output || url.pathname !== "/x" ||
          url.href !== `https://${idnaTest.output}/x`) {
        fail(subtest, `host is ${show(url.host)}, expected ${show(idnaTest.output)}`);
      }
    } catch (e) {
      fail(subtest, `threw ${e && e.name}`);
    }
  }
}

// url/IdnaTestV2.any.js and url/IdnaTestV2-removed.any.js
check("IdnaTestV2: every case of IdnaTestV2.json", (fail) => runIdna("IdnaTestV2.json", fail));
check("IdnaTestV2-removed: every case of IdnaTestV2-removed.json", (fail) => runIdna("IdnaTestV2-removed.json", fail));

// url/toascii.window.js, the URL cases (the <a> and <area> cases need a
// document).
check("toascii: every case of toascii.json, with URL", (fail) => {
  for (const hostTest of load("toascii.json")) {
    if (typeof hostTest === "string") {
      continue;
    }

    cases++;
    const input = "https://" + hostTest.input + "/x";
    let subtest = `${hostTest.input} (using URL)`;

    if (hostTest.output !== null) {
      try {
        const url = new URL(input);

        if (url.host !== hostTest.output || url.hostname !== hostTest.output || url.pathname !== "/x" ||
            url.href !== "https://" + hostTest.output + "/x") {
          fail(subtest, `host is ${show(url.host)}`);
        }
      } catch (e) {
        fail(subtest, `threw ${e && e.name}`);
      }
    } else {
      try {
        new URL(input);
        fail(subtest, "did not throw");
      } catch (e) {
        if (!(e instanceof TypeError)) {
          fail(subtest, `threw ${e && e.name}`);
        }
      }
    }

    for (const val of ["host", "hostname"]) {
      subtest = `${hostTest.input} (using URL.${val})`;
      const url = new URL("https://x/x");
      url[val] = hostTest.input;
      const expected = hostTest.output !== null ? hostTest.output : "x";

      if (url[val] !== expected) {
        fail(subtest, `${val} is ${show(url[val])}, expected ${show(expected)}`);
      }
    }
  }
});

console.log(`url data done: ${checks} checks, ${cases} cases, ${failures} failed (${skipped} skipped: newer Unicode)`);

if (failures > 0) {
  Forge.exitCode = 1;
}
