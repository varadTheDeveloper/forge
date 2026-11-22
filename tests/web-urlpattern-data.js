// Phase 10.5.2: WPT's URLPattern data, through the API.
//
// WPT's urlpattern/urlpattern.any.js runs resources/urlpatterntests.js over
// every case of resources/urlpatterntestdata.json. Forge vendors the data
// file unchanged in tests/wpt/urlpattern/resources (decision D29: WPT data
// is read as data, no WPT code runs), and this script performs the checks
// of urlpatterntests.js, transcribed by hand: one check, which names every
// failing case by its WPT subtest name.
//
// Usage: forge --allow-read=<tests/wpt/urlpattern/resources> web-urlpattern-data.js <that folder>
//
// Every failure prints a line starting with "URLPATTERN DATA FAIL"; the
// last line is "urlpattern data done: <cases> cases, <failures> failed".

"use strict";

const folder = Forge.args[0];
const separator = folder.includes("\\") ? "\\" : "/";
const data = JSON.parse(fs.readFileSync(`${folder}${separator}urlpatterntestdata.json`, "utf8"));

const kComponents = ["protocol", "username", "password", "hostname", "port", "password", "pathname", "search", "hash"];
const EARLIER_COMPONENTS = {
  protocol: [],
  hostname: ["protocol"],
  port: ["protocol", "hostname"],
  username: [],
  password: [],
  pathname: ["protocol", "hostname", "port"],
  search: ["protocol", "hostname", "port", "pathname"],
  hash: ["protocol", "hostname", "port", "pathname", "search"],
};

// The one check (its name is what tests/wpt/coverage.json cites).
const CHECK = "urlpatterntests: every case of urlpatterntestdata.json";
let cases = 0;
let failures = 0;

function show(value) {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

function check(condition, name, what) {
  if (!condition) {
    throw new Error(what);
  }
}

function throwsTypeError(body) {
  try {
    body();
  } catch (e) {
    return e instanceof TypeError;
  }
  return false;
}

// testharness.js's assert_object_equals for { input, groups } (undefined
// values compared as undefined, keys compared both ways).
function sameObject(actual, expected) {
  if (typeof expected !== "object" || expected === null) {
    return Object.is(actual, expected);
  }

  if (typeof actual !== "object" || actual === null) {
    return false;
  }

  const a = Object.keys(actual);
  const e = Object.keys(expected);

  if (a.length !== e.length) {
    return false;
  }

  for (const key of e) {
    if (!Object.prototype.hasOwnProperty.call(actual, key) || !sameObject(actual[key], expected[key])) {
      return false;
    }
  }

  return true;
}

function runCase(entry) {
  if (entry.expected_obj === "error") {
    check(throwsTypeError(() => new URLPattern(...entry.pattern)), "", "URLPattern() constructor did not throw");
    return;
  }

  const pattern = new URLPattern(...entry.pattern);
  const expectedObj = entry.expected_obj || {};

  for (const component of kComponents) {
    let expected = expectedObj[component];

    if (expected == undefined) {
      let baseURL = null;

      if (entry.pattern.length > 0 && entry.pattern[0].baseURL) {
        baseURL = new URL(entry.pattern[0].baseURL);
      } else if (entry.pattern.length > 1 && typeof entry.pattern[1] === "string") {
        baseURL = new URL(entry.pattern[1]);
      }

      if (entry.exactly_empty_components && entry.exactly_empty_components.includes(component)) {
        expected = "";
      } else if (typeof entry.pattern[0] === "object" && entry.pattern[0][component]) {
        expected = entry.pattern[0][component];
      } else if (typeof entry.pattern[0] === "object" &&
                 EARLIER_COMPONENTS[component].some((c) => c in entry.pattern[0])) {
        expected = "*";
      } else if (baseURL && component !== "username" && component !== "password") {
        let baseValue = baseURL[component];

        if (component === "protocol") {
          baseValue = baseValue.substring(0, baseValue.length - 1);
        } else if (component === "search" || component === "hash") {
          baseValue = baseValue.substring(1, baseValue.length);
        }

        expected = baseValue;
      } else {
        expected = "*";
      }
    }

    check(pattern[component] === expected, "", `compiled pattern property '${component}' is ${show(pattern[component])}, expected ${show(expected)}`);
  }

  if (entry.expected_match === "error") {
    check(throwsTypeError(() => pattern.test(...entry.inputs)), "", "test() did not throw");
    check(throwsTypeError(() => pattern.exec(...entry.inputs)), "", "exec() did not throw");
    return;
  }

  check(pattern.test(...entry.inputs) === !!entry.expected_match, "", `test() result is ${!entry.expected_match}`);
  const execResult = pattern.exec(...entry.inputs);

  if (!entry.expected_match || typeof entry.expected_match !== "object") {
    check(execResult === entry.expected_match, "", `exec() result is ${show(execResult)}, expected ${show(entry.expected_match)}`);
    return;
  }

  const expectedMatch = entry.expected_match;
  const expectedInputs = expectedMatch.inputs || entry.inputs;
  check(execResult.inputs.length === expectedInputs.length, "", "exec() result.inputs.length");

  for (let i = 0; i < execResult.inputs.length; ++i) {
    const input = execResult.inputs[i];
    const expectedInput = expectedInputs[i];

    if (typeof input === "string") {
      check(input === expectedInput, "", `exec() result.inputs[${i}]`);
      continue;
    }

    for (const component of kComponents) {
      check(input[component] === expectedInput[component], "", `exec() result.inputs[${i}][${component}]`);
    }
  }

  for (const component of kComponents) {
    let expectedComponent = expectedMatch[component];

    if (!expectedComponent) {
      expectedComponent = { input: "", groups: {} };

      if (!entry.exactly_empty_components || !entry.exactly_empty_components.includes(component)) {
        expectedComponent.groups["0"] = "";
      }
    }

    for (const key in expectedComponent.groups) {
      if (expectedComponent.groups[key] === null) {
        expectedComponent.groups[key] = undefined;
      }
    }

    check(sameObject(execResult[component], expectedComponent), "",
          `exec() result for ${component} is ${JSON.stringify(execResult[component])}, expected ${JSON.stringify(expectedComponent)}`);
  }
}

// urlpattern/urlpattern.any.js (resources/urlpatterntests.js)
for (const entry of data) {
  cases++;
  const subtest = `Pattern: ${JSON.stringify(entry.pattern)} Inputs: ${JSON.stringify(entry.inputs)}`;

  try {
    runCase(entry);
  } catch (e) {
    failures++;
    if (failures <= 40) {
      console.log(`URLPATTERN DATA FAIL ${CHECK}: ${subtest}: ${e && e.message ? e.message : String(e)}`);
    }
  }
}

console.log(`urlpattern data done: ${cases} cases, ${failures} failed`);

if (failures > 0) {
  Forge.exitCode = 1;
}
