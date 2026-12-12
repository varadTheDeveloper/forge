// Phase 10.6: performance (High Resolution Time, Performance Timeline,
// User Timing).
//
// The checks follow the Web Platform Tests for these APIs (hr-time/,
// user-timing/), transcribed by hand under the WPT subtest names so
// tests/wpt/coverage.json can map each one (decision D29). WPT runs each
// file in a global of its own; here the files run one after another, and
// the performance timeline is cleared between them. WPT's generated
// families run in one check per family. Forge's own checks follow at the
// end. Cases transcribed from WPT are under WPT's 3-Clause BSD License
// (tests/wpt/LICENSE.md).
//
// Every failure prints a line starting with "PERFORMANCE FAIL"; the last
// line is "performance done: <checks> checks, <failures> failed".

"use strict";

let checks = 0;
let failures = 0;
let filePending = [];

function fail(name, e) {
  failures++;
  console.log(`PERFORMANCE FAIL ${name}: ${e && e.message ? e.message : String(e)}`);
}

function test(name, body) {
  checks++;
  try {
    body();
  } catch (e) {
    fail(name, e);
  }
}

// async_test: `body(t)`; t.step_func(f) wraps a callback, t.step_func_done
// also finishes, t.done() finishes. Fails on a throw, or if not done within
// `ms` milliseconds.
function async_test(name, body, ms = 1000) {
  checks++;
  filePending.push(new Promise((resolve) => {
    let finished = false;
    const finish = (error) => {
      if (!finished) {
        finished = true;
        clearTimeout(timeout);
        if (error !== undefined) {
          fail(name, error);
        }
        resolve();
      }
    };
    const t = {
      done: () => finish(undefined),
      step_func: (f) => (...args) => {
        try {
          return f(...args);
        } catch (e) {
          finish(e);
        }
      },
      step_func_done: (f) => (...args) => {
        try {
          f(...args);
          finish(undefined);
        } catch (e) {
          finish(e);
        }
      },
      step_timeout: (f, delay) => setTimeout(() => {
        try {
          f.call(t);
        } catch (e) {
          finish(e);
        }
      }, delay),
    };
    const timeout = setTimeout(() => finish(new Error("timed out")), ms);
    try {
      body.call(t, t);
    } catch (e) {
      finish(e);
    }
  }));
}

function promise_test(name, body, ms = 1000) {
  checks++;
  filePending.push(new Promise((resolve) => {
    let finished = false;
    const finish = (error) => {
      if (!finished) {
        finished = true;
        clearTimeout(timeout);
        if (error !== undefined) {
          fail(name, error);
        }
        resolve();
      }
    };
    const timeout = setTimeout(() => finish(new Error("timed out")), ms);
    Promise.resolve().then(body).then(() => finish(undefined), (e) => finish(e || new Error("rejected")));
  }));
}

// The WPT files, run one after another.
const files = [];

function file(name, body) {
  files.push({ name, body });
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

function assert_greater_than(actual, expected, what = "") {
  if (!(actual > expected)) {
    throw new Error(`${what} expected ${show(actual)} > ${show(expected)}`);
  }
}

function assert_greater_than_equal(actual, expected, what = "") {
  if (!(actual >= expected)) {
    throw new Error(`${what} expected ${show(actual)} >= ${show(expected)}`);
  }
}

function assert_less_than_equal(actual, expected, what = "") {
  if (!(actual <= expected)) {
    throw new Error(`${what} expected ${show(actual)} <= ${show(expected)}`);
  }
}

function assert_approx_equals(actual, expected, epsilon, what = "") {
  if (!(Math.abs(actual - expected) <= epsilon)) {
    throw new Error(`${what} expected ${show(expected)} +/- ${epsilon}, got ${show(actual)}`);
  }
}

function assert_unreached(what = "") {
  throw new Error(`reached unreachable code: ${what}`);
}

function assert_throws_js(type, body, what = "") {
  try {
    body();
  } catch (e) {
    if (!(e instanceof type)) {
      throw new Error(`${what} threw ${e && e.name} (${e && e.message}) instead of ${type.name}`);
    }
    return;
  }
  throw new Error(`${what} did not throw`);
}

function assert_throws_dom(name, body, what = "") {
  try {
    body();
  } catch (e) {
    if (!(e instanceof DOMException) || e.name !== name) {
      throw new Error(`${what} threw ${e && e.name} (${e && e.message}) instead of ${name}`);
    }
    return;
  }
  throw new Error(`${what} did not throw`);
}

// user-timing/resources/user-timing-helper.js
function checkEntries(actualEntries, expectedEntries) {
  assert_equals(actualEntries.length, expectedEntries.length, "The length of actual and expected entries should match.");
  const actualEntrySet = new Set(actualEntries.map((ae) => ae.name));
  assert_equals(actualEntrySet.size, actualEntries.length, "Actual entry names are not unique");
  const expectedEntrySet = new Set(expectedEntries.map((ee) => ee.name));
  assert_equals(expectedEntrySet.size, expectedEntries.length, "Expected entry names are not unique");
  actualEntries.forEach((ae) => {
    const expectedEntry = expectedEntries.find((e) => e.name === ae.name);
    assert_true(!!expectedEntry, `Entry name '${ae.name}' was not found.`);
    checkEntry(ae, expectedEntry);
  });
}

function checkEntry(entry, { name, entryType, startTime, detail, duration }) {
  assert_equals(entry.name, name);
  assert_equals(entry.entryType, entryType);
  if (startTime !== undefined) {
    assert_equals(entry.startTime, startTime, `${name} startTime`);
  }
  if (detail !== undefined) {
    assert_equals(JSON.stringify(entry.detail), JSON.stringify(detail), `${name} detail`);
  }
  if (duration !== undefined) {
    assert_equals(entry.duration, duration, `${name} duration`);
  }
}

// user-timing/resources/webperftestharness.js
const timingAttributes = [
  "navigationStart", "unloadEventStart", "unloadEventEnd", "redirectStart", "redirectEnd", "fetchStart",
  "domainLookupStart", "domainLookupEnd", "connectStart", "connectEnd", "secureConnectionStart",
  "requestStart", "responseStart", "responseEnd", "domLoading", "domInteractive",
  "domContentLoadedEventStart", "domContentLoadedEventEnd", "domComplete", "loadEventStart", "loadEventEnd",
];

// ---------------------------------------------------------------------
// hr-time/basic.any.js
// ---------------------------------------------------------------------

file("hr-time/basic.any.js", () => {
  test("self.performance.now() is a function that returns a number", () => {
    assert_true((self.performance !== undefined), "self.performance exists");
    assert_equals(typeof self.performance, "object", "self.performance is an object");
    assert_equals((typeof self.performance.now), "function", "self.performance.now() is a function");
    assert_equals(typeof self.performance.now(), "number", "self.performance.now() returns a number");
  });

  test("self.performance.now() returns a positive number", () => {
    assert_true(self.performance.now() > 0);
  });

  test("self.performance.now() difference is not negative", () => {
    const now1 = self.performance.now();
    const now2 = self.performance.now();
    assert_true((now2 - now1) >= 0);
  });

  async_test("High resolution time has approximately the right relative magnitude", function () {
    const initial_hrt = self.performance.now();
    const initial_date = Date.now();
    this.step_timeout(function () {
      const final_hrt = self.performance.now();
      const final_date = Date.now();
      assert_approx_equals(final_hrt - initial_hrt, final_date - initial_date, 30, "High resolution time value increased by approximately the same amount as time from date object");
      this.done();
    }, 2000);
  }, 3000);

  test("Performance interface extends EventTarget.", () => {
    let didHandle = false;
    self.performance.addEventListener("testEvent", function () {
      didHandle = true;
    }, { once: true });
    self.performance.dispatchEvent(new Event("testEvent"));
    assert_true(didHandle, "Performance extends EventTarget, so event dispatching should work.");
  });
});

// ---------------------------------------------------------------------
// hr-time/monotonic-clock.any.js
// ---------------------------------------------------------------------

file("hr-time/monotonic-clock.any.js", () => {
  test("self.performance.now() returns a positive number (monotonic-clock.any.js)", () => {
    assert_true(self.performance.now() > 0, "self.performance.now() returns positive numbers");
  });

  test("self.performance.now() difference is not negative (monotonic-clock.any.js)", () => {
    const now1 = self.performance.now();
    const now2 = self.performance.now();
    assert_true((now2 - now1) >= 0, "self.performance.now() difference is not negative");
  });
});

// ---------------------------------------------------------------------
// user-timing/buffered-flag.any.js
// ---------------------------------------------------------------------

file("user-timing/buffered-flag.any.js", () => {
  async_test("PerformanceObserver with buffered flag sees previous marks", (t) => {
    new PerformanceObserver(() => {
      new PerformanceObserver(t.step_func_done((list) => {
        const entries = list.getEntries();
        assert_equals(entries.length, 1, "There should be 1 mark entry.");
        assert_equals(entries[0].entryType, "mark");
      })).observe({ type: "mark", buffered: true });
    }).observe({ entryTypes: ["mark"] });
    performance.mark("foo");
  });

  async_test("PerformanceObserver with buffered flag sees previous measures", (t) => {
    new PerformanceObserver(() => {
      new PerformanceObserver(t.step_func_done((list) => {
        const entries = list.getEntries();
        assert_equals(entries.length, 1, "There should be 1 measure entry.");
        assert_equals(entries[0].entryType, "measure");
      })).observe({ type: "measure", buffered: true });
    }).observe({ entryTypes: ["measure"] });
    performance.measure("bar");
  });
});

// ---------------------------------------------------------------------
// user-timing/case-sensitivity.any.js
// ---------------------------------------------------------------------

file("user-timing/case-sensitivity.any.js", () => {
  test("getEntriesByType values are case sensitive", () => {
    assert_equals(typeof self.performance, "object");
    assert_equals(typeof self.performance.getEntriesByType, "function");
    self.performance.mark("mark1");
    self.performance.measure("measure1");
    const type = ["mark", "measure"];
    type.forEach(function (entryType) {
      if (PerformanceObserver.supportedEntryTypes.includes(entryType)) {
        const entryTypeUpperCased = entryType.toUpperCase();
        const entryTypeCapitalized = entryType[0].toUpperCase() + entryType.substring(1);
        const lowerList = self.performance.getEntriesByType(entryType);
        const upperList = self.performance.getEntriesByType(entryTypeUpperCased);
        const mixedList = self.performance.getEntriesByType(entryTypeCapitalized);
        assert_greater_than(lowerList.length, 0, "Entries exist");
        assert_equals(upperList.length, 0, "upper case");
        assert_equals(mixedList.length, 0, "capitalized");
      }
    });
  });
});

// ---------------------------------------------------------------------
// user-timing/clear_*.any.js
// ---------------------------------------------------------------------

file("user-timing/clear_all_marks.any.js", () => {
  test("Clearing all marks remove all of them.", () => {
    self.performance.mark("mark1");
    self.performance.mark("mark2");
    let entries = self.performance.getEntriesByType("mark");
    assert_equals(entries.length, 2, "Two marks have been created for this test.");
    self.performance.clearMarks();
    entries = self.performance.getEntriesByType("mark");
    assert_equals(entries.length, 0, "All marks have been cleared.");
  });
});

file("user-timing/clear_all_measures.any.js", () => {
  test("Clearing all marks remove all of them. (clear_all_measures.any.js)", () => {
    self.performance.mark("mark1");
    self.performance.measure("measure1", "mark1");
    self.performance.mark("mark2");
    self.performance.measure("measure2", "mark2");
    let entries = self.performance.getEntriesByType("measure");
    assert_equals(entries.length, 2, "Two measures have been created for this test.");
    self.performance.clearMeasures();
    entries = self.performance.getEntriesByType("measure");
    assert_equals(entries.length, 0, "all measures cleared");
  });
});

file("user-timing/clear_non_existent_mark.any.js", () => {
  test("Clearing a non-existent mark doesn't affect existing marks", () => {
    self.performance.mark("mark1");
    self.performance.mark("mark2");
    let entries = self.performance.getEntriesByType("mark");
    assert_equals(entries.length, 2, "Two marks have been created for this test.");
    self.performance.clearMarks("mark3");
    entries = self.performance.getEntriesByName("mark1");
    assert_equals(entries[0].name, "mark1", "mark1 is still there");
    entries = self.performance.getEntriesByName("mark2");
    assert_equals(entries[0].name, "mark2", "mark2 is still there");
  });
});

file("user-timing/clear_non_existent_measure.any.js", () => {
  test("Clearing a non-existent measure doesn't affect existing measures", () => {
    self.performance.mark("mark1");
    self.performance.measure("measure1", "mark1");
    self.performance.mark("mark2");
    self.performance.measure("measure2", "mark2");
    let entries = self.performance.getEntriesByType("measure");
    assert_equals(entries.length, 2, "Two measures have been created for this test.");
    self.performance.clearMeasures("measure3");
    entries = self.performance.getEntriesByName("measure1");
    assert_equals(entries[0].name, "measure1", "measure1 is still there");
    entries = self.performance.getEntriesByName("measure2");
    assert_equals(entries[0].name, "measure2", "measure2 is still there");
  });
});

file("user-timing/clear_one_mark.any.js", () => {
  test("Clearing an existent mark doesn't affect other existing marks", () => {
    self.performance.mark("mark1");
    self.performance.mark("mark2");
    let entries = self.performance.getEntriesByType("mark");
    assert_equals(entries.length, 2, "Two marks have been created for this test.");
    self.performance.clearMarks("mark1");
    entries = self.performance.getEntriesByName("mark1");
    assert_equals(entries.length, 0, "mark1 was cleared");
    entries = self.performance.getEntriesByName("mark2");
    assert_equals(entries[0].name, "mark2", "mark2 is still there");
  });
});

file("user-timing/clear_one_measure.any.js", () => {
  test("Clearing an existent measure doesn't affect other existing measures", () => {
    self.performance.mark("mark1");
    self.performance.measure("measure1", "mark1");
    self.performance.mark("mark2");
    self.performance.measure("measure2", "mark2");
    let entries = self.performance.getEntriesByType("measure");
    assert_equals(entries.length, 2, "Two measures have been created for this test.");
    self.performance.clearMeasures("measure1");
    entries = self.performance.getEntriesByName("measure1");
    assert_equals(entries.length, 0, "measure1 was cleared");
    entries = self.performance.getEntriesByName("measure2");
    assert_equals(entries[0].name, "measure2", "measure2 is still there");
  });
});

// ---------------------------------------------------------------------
// user-timing/entry_type.any.js
// ---------------------------------------------------------------------

file("user-timing/entry_type.any.js", () => {
  test("Validate the user timing entry type PerformanceMark", () => {
    self.performance.mark("mark");
    const mark_entry = self.performance.getEntriesByName("mark")[0];
    assert_equals(Object.prototype.toString.call(mark_entry), "[object PerformanceMark]", "Class name of mark entry should be PerformanceMark.");
  });

  test("Validate the user timing entry type PerformanceMeasure", () => {
    self.performance.measure("measure");
    const measure_entry = self.performance.getEntriesByName("measure")[0];
    assert_equals(Object.prototype.toString.call(measure_entry), "[object PerformanceMeasure]", "Class name of measure entry should be PerformanceMeasure.");
  });
});

// ---------------------------------------------------------------------
// user-timing/mark-entry-constructor.any.js
// ---------------------------------------------------------------------

file("user-timing/mark-entry-constructor.any.js", () => {
  test("Mark entry can be created by 'new PerformanceMark(string)'.", () => {
    const entry = new PerformanceMark("name");
    assert_true(entry instanceof PerformanceMark);
    checkEntry(entry, { name: "name", entryType: "mark" });
  });

  test("Mark entry can be created by 'new PerformanceMark(string, {})'.", () => {
    const entry = new PerformanceMark("name", {});
    assert_true(entry instanceof PerformanceMark);
    checkEntry(entry, { name: "name", entryType: "mark" });
  });

  test("Mark entry can be created by 'new PerformanceMark(string, {startTime})'.", () => {
    const entry = new PerformanceMark("name", { startTime: 1 });
    assert_true(entry instanceof PerformanceMark);
    checkEntry(entry, { name: "name", entryType: "mark", startTime: 1 });
  });

  test("Mark entry can be created by 'new PerformanceMark(string, {detail})'.", () => {
    const entry = new PerformanceMark("name", { detail: { info: "abc" } });
    assert_true(entry instanceof PerformanceMark);
    checkEntry(entry, { name: "name", entryType: "mark", detail: { info: "abc" } });
  });

  test("Mark entry can be created by 'new PerformanceMark(string, {startTime, detail})'.", () => {
    const entry = new PerformanceMark("name", { startTime: 1, detail: { info: "abc" } });
    assert_true(entry instanceof PerformanceMark);
    checkEntry(entry, { name: "name", entryType: "mark", startTime: 1, detail: { info: "abc" } });
  });

  test("Using new PerformanceMark() shouldn't add the entry to performance timeline.", () => {
    const entry = new PerformanceMark("name");
    assert_true(entry instanceof PerformanceMark);
    checkEntry(entry, { name: "name", entryType: "mark" });
    assert_equals(performance.getEntriesByName("name").length, 0);
  });
});

// ---------------------------------------------------------------------
// user-timing/mark-errors.any.js (each case through performance.mark,
// called without a `this` as WPT does, and through new PerformanceMark)
// ---------------------------------------------------------------------

file("user-timing/mark-errors.any.js", () => {
  const markConstructionTests = [
    ["[performance.mark]: Number should be rejected as the mark-options.",
     "[new PerformanceMark]: Number should be rejected as the mark-options.",
     (newMarkFunction) => assert_throws_js(TypeError, () => { newMarkFunction("mark1", 123); }, "Number")],
    ["[performance.mark]: NaN should be rejected as the mark-options.",
     "[new PerformanceMark]: NaN should be rejected as the mark-options.",
     (newMarkFunction) => assert_throws_js(TypeError, () => { newMarkFunction("mark1", NaN); }, "NaN")],
    ["[performance.mark]: Infinity should be rejected as the mark-options.",
     "[new PerformanceMark]: Infinity should be rejected as the mark-options.",
     (newMarkFunction) => assert_throws_js(TypeError, () => { newMarkFunction("mark1", Infinity); }, "Infinity")],
    ["[performance.mark]: String should be rejected as the mark-options.",
     "[new PerformanceMark]: String should be rejected as the mark-options.",
     (newMarkFunction) => assert_throws_js(TypeError, () => { newMarkFunction("mark1", "string"); }, "String")],
    ["[performance.mark]: Negative startTime in mark-options should be rejected",
     "[new PerformanceMark]: Negative startTime in mark-options should be rejected",
     (newMarkFunction) => assert_throws_js(TypeError, () => { newMarkFunction("mark1", { startTime: -1 }); }, "Negative startTime")],
  ];

  for (const [markName, constructorName, testFunction] of markConstructionTests) {
    test(markName, () => testFunction(self.performance.mark));
    test(constructorName, () => testFunction((name, obj) => new PerformanceMark(name, obj)));
  }
});

// ---------------------------------------------------------------------
// user-timing/mark-l3.any.js
// ---------------------------------------------------------------------

file("user-timing/mark-l3.any.js", () => {
  async_test("mark entries' detail and startTime are customizable.", function (t) {
    let mark_entries = [];
    const expected_entries = [
      { entryType: "mark", name: "mark1", detail: null },
      { entryType: "mark", name: "mark2", detail: null },
      { entryType: "mark", name: "mark3", detail: null },
      { entryType: "mark", name: "mark4", detail: null },
      { entryType: "mark", name: "mark5", detail: null },
      { entryType: "mark", name: "mark6", detail: {} },
      { entryType: "mark", name: "mark7", detail: { info: "abc" } },
      { entryType: "mark", name: "mark8", detail: null, startTime: 234.56 },
      { entryType: "mark", name: "mark9", detail: { count: 3 }, startTime: 345.67 },
    ];
    const observer = new PerformanceObserver(t.step_func(function (entryList, obs) {
      mark_entries = mark_entries.concat(entryList.getEntries());
      if (mark_entries.length >= expected_entries.length) {
        checkEntries(mark_entries, expected_entries);
        observer.disconnect();
        t.done();
      }
    }));
    self.performance.clearMarks();
    observer.observe({ entryTypes: ["mark"] });
    const returned_entries = [];
    returned_entries.push(self.performance.mark("mark1"));
    returned_entries.push(self.performance.mark("mark2", undefined));
    returned_entries.push(self.performance.mark("mark3", null));
    returned_entries.push(self.performance.mark("mark4", {}));
    returned_entries.push(self.performance.mark("mark5", { detail: null }));
    returned_entries.push(self.performance.mark("mark6", { detail: {} }));
    returned_entries.push(self.performance.mark("mark7", { detail: { info: "abc" } }));
    returned_entries.push(self.performance.mark("mark8", { startTime: 234.56 }));
    returned_entries.push(self.performance.mark("mark9", { detail: { count: 3 }, startTime: 345.67 }));
    checkEntries(returned_entries, expected_entries);
  });
});

// ---------------------------------------------------------------------
// user-timing/mark-measure-return-objects.any.js
// ---------------------------------------------------------------------

file("user-timing/mark-measure-return-objects.any.js", () => {
  async_test("L3: performance.measure(name) should return an entry.", (t) => {
    self.performance.clearMeasures();
    const measure = self.performance.measure("measure1");
    assert_true(measure instanceof PerformanceMeasure);
    t.done();
  });

  async_test("L3: performance.measure(name, param1) should return an entry.", (t) => {
    self.performance.clearMeasures();
    const measure = self.performance.measure("measure2", { start: 12, end: 23 });
    assert_true(measure instanceof PerformanceMeasure);
    t.done();
  });

  async_test("L3: performance.measure(name, param1, param2) should return an entry.", (t) => {
    self.performance.clearMeasures();
    self.performance.mark("1");
    self.performance.mark("2");
    const measure = self.performance.measure("measure3", "1", "2");
    assert_true(measure instanceof PerformanceMeasure);
    t.done();
  });

  async_test("L3: performance.mark(name) should return an entry.", (t) => {
    self.performance.clearMarks();
    const mark = self.performance.mark("mark1");
    assert_true(mark instanceof PerformanceMark);
    t.done();
  });

  async_test("L3: performance.mark(name, param) should return an entry.", (t) => {
    self.performance.clearMarks();
    const mark = self.performance.mark("mark2", { startTime: 34 });
    assert_true(mark instanceof PerformanceMark);
    t.done();
  });
});

// ---------------------------------------------------------------------
// user-timing/mark.any.js
// ---------------------------------------------------------------------

file("user-timing/mark.any.js", () => {
  const testThreshold = 20;
  const expectedTimes = [];

  function match_entries(entries, index) {
    const entry = entries[index];
    const match = self.performance.getEntriesByName("mark")[index];
    assert_equals(entry.name, match.name, "entry.name");
    assert_equals(entry.startTime, match.startTime, "entry.startTime");
    assert_equals(entry.entryType, match.entryType, "entry.entryType");
    assert_equals(entry.duration, match.duration, "entry.duration");
  }

  function filter_entries_by_type(entryList, entryType) {
    const testEntries = [];
    for (const i in entryList) {
      if (entryList[i].entryType == entryType) {
        testEntries.push(entryList[i]);
      }
    }
    return testEntries;
  }

  test("Entry 0 is properly created", () => {
    self.performance.mark("mark");
    expectedTimes[0] = self.performance.now();
    const entries = self.performance.getEntriesByName("mark");
    assert_equals(entries.length, 1);
  });

  test("Entry 1 is properly created", () => {
    self.performance.mark("mark");
    expectedTimes[1] = self.performance.now();
    const entries = self.performance.getEntriesByName("mark");
    assert_equals(entries.length, 2);
  });

  // test_mark(index), for entries 0 and 1: [name for 0, name for 1, check].
  const markChecks = [
    ["Entry 0 has the proper name", "Entry 1 has the proper name", (index) => {
      const entries = self.performance.getEntriesByName("mark");
      assert_equals(entries[index].name, "mark", "Entry has the proper name");
    }],
    ["Entry 0 startTime is approximately correct (up to 20ms difference allowed)",
     "Entry 1 startTime is approximately correct (up to 20ms difference allowed)", (index) => {
      const entries = self.performance.getEntriesByName("mark");
      assert_approx_equals(entries[index].startTime, expectedTimes[index], testThreshold);
    }],
    ["Entry 0 has the proper entryType", "Entry 1 has the proper entryType", (index) => {
      const entries = self.performance.getEntriesByName("mark");
      assert_equals(entries[index].entryType, "mark");
    }],
    ["Entry 0 duration == 0", "Entry 1 duration == 0", (index) => {
      const entries = self.performance.getEntriesByName("mark");
      assert_equals(entries[index].duration, 0);
    }],
    ["getEntriesByName(\"mark\", \"mark\")[0] returns an object containing a \"mark\" mark",
     "getEntriesByName(\"mark\", \"mark\")[1] returns an object containing a \"mark\" mark", (index) => {
      const entries = self.performance.getEntriesByName("mark", "mark");
      assert_equals(entries[index].name, "mark");
    }],
    ["The mark returned by getEntriesByName(\"mark\", \"mark\")[0] matches the mark returned by getEntriesByName(\"mark\")[0]",
     "The mark returned by getEntriesByName(\"mark\", \"mark\")[1] matches the mark returned by getEntriesByName(\"mark\")[1]", (index) => {
      const entries = self.performance.getEntriesByName("mark", "mark");
      match_entries(entries, index);
    }],
    ["getEntries()[0] returns an object containing a \"mark\" mark",
     "getEntries()[1] returns an object containing a \"mark\" mark", (index) => {
      const entries = filter_entries_by_type(self.performance.getEntries(), "mark");
      assert_equals(entries[index].name, "mark");
    }],
    ["The mark returned by getEntries()[0] matches the mark returned by getEntriesByName(\"mark\")[0]",
     "The mark returned by getEntries()[1] matches the mark returned by getEntriesByName(\"mark\")[1]", (index) => {
      const entries = filter_entries_by_type(self.performance.getEntries(), "mark");
      match_entries(entries, index);
    }],
    ["getEntriesByType(\"mark\")[0] returns an object containing a \"mark\" mark",
     "getEntriesByType(\"mark\")[1] returns an object containing a \"mark\" mark", (index) => {
      const entries = self.performance.getEntriesByType("mark");
      assert_equals(entries[index].name, "mark");
    }],
    ["The mark returned by getEntriesByType(\"mark\")[0] matches the mark returned by getEntriesByName(\"mark\")[0]",
     "The mark returned by getEntriesByType(\"mark\")[1] matches the mark returned by getEntriesByName(\"mark\")[1]", (index) => {
      const entries = self.performance.getEntriesByType("mark");
      match_entries(entries, index);
    }],
  ];

  for (let index = 0; index < expectedTimes.length; index++) {
    for (const check of markChecks) {
      test(check[index], () => check[2](index));
    }
  }
});

// ---------------------------------------------------------------------
// user-timing/measure-l3.any.js
// ---------------------------------------------------------------------

file("user-timing/measure-l3.any.js", () => {
  function endTime(entry) {
    return entry.startTime + entry.duration;
  }

  test("When the end mark is given and the start is unprovided, the end time of the measure entry should be the end mark's time, the start time should be 0.", () => {
    performance.clearMarks();
    performance.clearMeasures();
    const markEntry = performance.mark("mark", { startTime: 123 });
    const measureEntry = performance.measure("A", undefined, "mark");
    assert_equals(measureEntry.startTime, 0);
    assert_equals(endTime(measureEntry), markEntry.startTime);
  });

  test("When the start mark is given and the end is unprovided, the start time of the measure entry should be the start mark's time, the end should be now.", () => {
    performance.clearMarks();
    performance.clearMeasures();
    const markEntry = performance.mark("mark", { startTime: 123 });
    const endMin = Number(performance.now().toFixed(2));
    const measureEntry = performance.measure("A", "mark", undefined);
    const endMax = Number(performance.now().toFixed(2));
    assert_equals(measureEntry.startTime, markEntry.startTime);
    assert_greater_than_equal(Number(endTime(measureEntry).toFixed(2)), endMin);
    assert_greater_than_equal(endMax, Number(endTime(measureEntry).toFixed(2)));
  });

  test("When start and end mark are both given, the start time and end time of the measure entry should be the marks' time, repectively", () => {
    performance.clearMarks();
    performance.clearMeasures();
    const markEntry = performance.mark("mark", { startTime: 123 });
    const measureEntry = performance.measure("A", "mark", "mark");
    assert_equals(endTime(measureEntry), markEntry.startTime);
    assert_equals(measureEntry.startTime, markEntry.startTime);
  });
});

// ---------------------------------------------------------------------
// user-timing/measure-with-dict.any.js
// ---------------------------------------------------------------------

file("user-timing/measure-with-dict.any.js", () => {
  function cleanupPerformanceTimeline() {
    performance.clearMarks();
    performance.clearMeasures();
  }

  async_test("measure entries' detail and start/end are customizable", function (t) {
    let measureEntries = [];
    const timeStamp1 = 784.4;
    const timeStamp2 = 1234.5;
    const timeStamp3 = 66.6;
    const expectedEntries = [
      { entryType: "measure", name: "measure1", detail: null, startTime: 0 },
      { entryType: "measure", name: "measure2", detail: null, startTime: 0 },
      { entryType: "measure", name: "measure3", detail: null, startTime: 0 },
      { entryType: "measure", name: "measure4", detail: null },
      { entryType: "measure", name: "measure5", detail: null, startTime: 0 },
      { entryType: "measure", name: "measure6", detail: null, startTime: timeStamp1 },
      { entryType: "measure", name: "measure7", detail: null, startTime: timeStamp1, duration: timeStamp2 - timeStamp1 },
      { entryType: "measure", name: "measure8", detail: null, startTime: 0 },
      { entryType: "measure", name: "measure9", detail: null, startTime: 0 },
      { entryType: "measure", name: "measure10", detail: null, startTime: timeStamp1 },
      { entryType: "measure", name: "measure11", detail: null, startTime: timeStamp3 },
      { entryType: "measure", name: "measure12", detail: null, startTime: 0 },
      { entryType: "measure", name: "measure13", detail: null, startTime: 0 },
      { entryType: "measure", name: "measure14", detail: null, startTime: timeStamp3, duration: timeStamp1 - timeStamp3 },
      { entryType: "measure", name: "measure15", detail: null, startTime: timeStamp1, duration: timeStamp2 - timeStamp1 },
      { entryType: "measure", name: "measure16", detail: null, startTime: timeStamp1 },
      { entryType: "measure", name: "measure17", detail: { customInfo: 159 }, startTime: timeStamp3, duration: timeStamp2 - timeStamp3 },
      { entryType: "measure", name: "measure18", detail: null, startTime: timeStamp1, duration: timeStamp2 - timeStamp1 },
      { entryType: "measure", name: "measure19", detail: null, startTime: timeStamp1, duration: timeStamp2 - timeStamp1 },
      { entryType: "measure", name: "measure20", detail: null, startTime: 0 },
      { entryType: "measure", name: "measure21", detail: null, startTime: 0 },
      { entryType: "measure", name: "measure22", detail: null, startTime: 0 },
      { entryType: "measure", name: "measure23", detail: null, startTime: 0 },
    ];
    const observer = new PerformanceObserver(t.step_func(function (entryList, obs) {
      measureEntries = measureEntries.concat(entryList.getEntries());
      if (measureEntries.length >= expectedEntries.length) {
        checkEntries(measureEntries, expectedEntries);
        observer.disconnect();
        cleanupPerformanceTimeline();
        t.done();
      }
    }));
    observer.observe({ entryTypes: ["measure"] });
    self.performance.mark("mark1", { detail: { randomInfo: 3 }, startTime: timeStamp1 });
    self.performance.mark("mark2", { startTime: timeStamp2 });
    const returnedEntries = [];
    returnedEntries.push(self.performance.measure("measure1"));
    returnedEntries.push(self.performance.measure("measure2", undefined));
    returnedEntries.push(self.performance.measure("measure3", null));
    returnedEntries.push(self.performance.measure("measure4", "mark1"));
    returnedEntries.push(self.performance.measure("measure5", null, "mark1"));
    returnedEntries.push(self.performance.measure("measure6", "mark1", undefined));
    returnedEntries.push(self.performance.measure("measure7", "mark1", "mark2"));
    returnedEntries.push(self.performance.measure("measure8", {}));
    returnedEntries.push(self.performance.measure("measure9", { start: undefined }));
    returnedEntries.push(self.performance.measure("measure10", { start: "mark1" }));
    returnedEntries.push(self.performance.measure("measure11", { start: timeStamp3 }));
    returnedEntries.push(self.performance.measure("measure12", { end: undefined }));
    returnedEntries.push(self.performance.measure("measure13", { end: "mark1" }));
    returnedEntries.push(self.performance.measure("measure14", { start: timeStamp3, end: "mark1" }));
    returnedEntries.push(self.performance.measure("measure15", { start: timeStamp1, end: timeStamp2, detail: undefined }));
    returnedEntries.push(self.performance.measure("measure16", { start: "mark1", end: undefined, detail: null }));
    returnedEntries.push(self.performance.measure("measure17", { start: timeStamp3, end: "mark2", detail: { customInfo: 159 } }));
    returnedEntries.push(self.performance.measure("measure18", { start: timeStamp1, duration: timeStamp2 - timeStamp1 }));
    returnedEntries.push(self.performance.measure("measure19", { duration: timeStamp2 - timeStamp1, end: timeStamp2 }));
    returnedEntries.push(self.performance.measure("measure20", {}, "mark1"));
    returnedEntries.push(self.performance.measure("measure21", null, "mark1"));
    returnedEntries.push(self.performance.measure("measure22", undefined, "mark1"));
    returnedEntries.push(self.performance.measure("measure23", { invalidDict: 1 }, "mark1"));
    checkEntries(returnedEntries, expectedEntries);
  });

  test("measure should throw a TypeError when passed an invalid argument combination", () => {
    assert_throws_js(TypeError, () => {
      self.performance.measure("optionsAndNumberEnd", { "start": 2 }, 12);
    }, "options object and an end time");
    assert_throws_js(TypeError, () => {
      self.performance.measure("optionsAndMarkEnd", { "start": 2 }, "mark1");
    }, "options object and an end mark");
    assert_throws_js(TypeError, () => {
      self.performance.measure("negativeStartInOptions", { "start": -1 });
    }, "negative start");
    assert_throws_js(TypeError, () => {
      self.performance.measure("negativeEndInOptions", { "end": -1 });
    }, "negative end");
  });
});

// ---------------------------------------------------------------------
// user-timing/measure_syntax_err.any.js
// ---------------------------------------------------------------------

file("user-timing/measure_syntax_err.any.js", () => {
  test("Create a mark \"existing_mark\"", () => {
    self.performance.mark("existing_mark");
    const entries = self.performance.getEntriesByName("existing_mark");
    assert_equals(entries.length, 1);
    self.performance.measure("measure", "existing_mark");
  });

  test("self.performance.measure(\"measure\", \"mark\"), where \"mark\" is a non-existent mark, throws a SyntaxError exception.", () => {
    assert_throws_dom("SyntaxError", () => {
      self.performance.measure("measure", "mark");
    });
  });

  test("self.performance.measure(\"measure\", \"mark\", \"existing_mark\"), where \"mark\" is a non-existent mark, throws a SyntaxError exception.", () => {
    assert_throws_dom("SyntaxError", () => {
      self.performance.measure("measure", "mark", "existing_mark");
    });
  });

  test("self.performance.measure(\"measure\", \"existing_mark\", \"mark\"), where \"mark\" is a non-existent mark, throws a SyntaxError exception.", () => {
    assert_throws_dom("SyntaxError", () => {
      self.performance.measure("measure", "existing_mark", "mark");
    });
  });

  test("self.performance.measure(\"measure\", \"mark\", \"mark\"), where \"mark\" is a non-existent mark, throws a SyntaxError exception.", () => {
    assert_throws_dom("SyntaxError", () => {
      self.performance.measure("measure", "mark", "mark");
    });
  });
});

// ---------------------------------------------------------------------
// user-timing/structured-serialize-detail.any.js
// ---------------------------------------------------------------------

file("user-timing/structured-serialize-detail.any.js", () => {
  test("The detail property in the mark constructor should be structured-clone.", () => {
    performance.clearMarks();
    const detail = { randomInfo: 123 };
    const markEntry = new PerformanceMark("A", { detail });
    assert_equals(markEntry.detail.randomInfo, detail.randomInfo);
    assert_not_equals(markEntry.detail, detail);
  });

  test("The detail property in the mark method should be structured-clone.", () => {
    performance.clearMarks();
    const detail = { randomInfo: 123 };
    const markEntry = performance.mark("A", { detail });
    assert_equals(markEntry.detail.randomInfo, detail.randomInfo);
    assert_not_equals(markEntry.detail, detail);
  });

  test("When accessing detail from a mark entry and the detail is not provided, just return a null value.", () => {
    performance.clearMarks();
    const markEntry = performance.mark("A");
    assert_equals(markEntry.detail, null);
  });

  test("Mark: Throw an exception when the detail property cannot be structured-serialized.", () => {
    performance.clearMarks();
    const detail = { unserializable: Symbol() };
    assert_throws_dom("DataCloneError", () => {
      new PerformanceMark("A", { detail });
    }, "Trying to structured-serialize a Symbol.");
  });

  test("The detail property in the measure method should be structured-clone.", () => {
    performance.clearMeasures();
    const detail = { randomInfo: 123 };
    const measureEntry = performance.measure("A", { start: 0, detail });
    assert_equals(measureEntry.detail.randomInfo, detail.randomInfo);
    assert_not_equals(measureEntry.detail, detail);
  });

  test("The detail property in the measure method should be the same reference.", () => {
    performance.clearMeasures();
    const detail = { randomInfo: 123 };
    const measureEntry = performance.measure("A", { start: 0, detail });
    assert_equals(measureEntry.detail, measureEntry.detail);
  });

  test("When accessing detail from a measure entry and the detail is not provided, just return a null value.", () => {
    performance.clearMeasures();
    const measureEntry = performance.measure("A");
    assert_equals(measureEntry.detail, null);
  });

  test("Measure: Throw an exception when the detail property cannot be structured-serialized.", () => {
    performance.clearMeasures();
    const detail = { unserializable: Symbol() };
    assert_throws_dom("DataCloneError", () => {
      performance.measure("A", { start: 0, detail });
    }, "Trying to structured-serialize a Symbol.");
  });

  test("The detail object is cloned when passed to mark API.", () => {
    const bar = { 1: 2 };
    const detail = { foo: 1, bar };
    const mark = performance.mark("m", { detail });
    detail.foo = 2;
    assert_equals(mark.detail.foo, 1);
  });
});

// ---------------------------------------------------------------------
// user-timing/supported-usertiming-types.any.js
// ---------------------------------------------------------------------

file("user-timing/supported-usertiming-types.any.js", () => {
  test("supportedEntryTypes contains 'mark' and 'measure'.", () => {
    if (typeof PerformanceObserver.supportedEntryTypes === "undefined") {
      assert_unreached("supportedEntryTypes is not supported.");
    }
    const types = PerformanceObserver.supportedEntryTypes;
    assert_true(types.includes("mark"), "There should be 'mark' in PerformanceObserver.supportedEntryTypes");
    assert_true(types.includes("measure"), "There should be 'measure' in PerformanceObserver.supportedEntryTypes");
    assert_greater_than(types.indexOf("measure"), types.indexOf("mark"), "The 'measure' entry should appear after the 'mark' entry");
  });

  const entryTypes = [
    ["'mark' entries should be observable.", "mark", () => { performance.mark("foo"); }],
    ["'measure' entries should be observable.", "measure", () => { performance.measure("bar"); }],
  ];

  for (const [name, entryType, force] of entryTypes) {
    promise_test(name, async () => {
      await new Promise((resolve) => {
        new PerformanceObserver(function (list, observer) {
          observer.disconnect();
          resolve();
        }).observe({ entryTypes: [entryType] });
        force();
      });
    });
  }
});

// ---------------------------------------------------------------------
// user-timing/user_timing_exists.any.js
// ---------------------------------------------------------------------

file("user-timing/user_timing_exists.any.js", () => {
  test("self.performance.mark is defined.", () => {
    assert_not_equals(self.performance.mark, undefined);
  });

  test("self.performance.clearMarks is defined.", () => {
    assert_not_equals(self.performance.clearMarks, undefined);
  });

  test("self.performance.measure is defined.", () => {
    assert_not_equals(self.performance.measure, undefined);
  });

  test("self.performance.clearMeasures is defined.", () => {
    assert_not_equals(self.performance.clearMeasures, undefined);
  });
});

// ---------------------------------------------------------------------
// user-timing/invoke_with_timing_attributes.worker.js (Forge's global,
// like a worker's, is not a Window)
// ---------------------------------------------------------------------

file("user-timing/invoke_with_timing_attributes.worker.js", () => {
  test("performance.mark should not throw if used with timing attribute (every attribute) in workers", () => {
    for (const attrName of timingAttributes) {
      performance.mark(attrName);
      performance.clearMarks(attrName);
    }
  });

  test("performance.measure should not throw if used with timing attribute (every attribute) in workers", () => {
    for (const attrName of timingAttributes) {
      performance.measure(attrName);
      performance.clearMeasures(attrName);
    }
  });
});

// ---------------------------------------------------------------------
// user-timing/performance-measure-invalid.worker.js
// ---------------------------------------------------------------------

file("user-timing/performance-measure-invalid.worker.js", () => {
  test("When converting 'navigationStart' to a timestamp, the global object has to be a Window object.", () => {
    assert_throws_js(TypeError, () => {
      performance.measure("name", "navigationStart", "navigationStart");
    });
  });

  test("When converting 'navigationStart' to a timestamp and a mark named 'navigationStart' exists, the global object has to be a Window object.", () => {
    assert_throws_js(TypeError, () => {
      performance.mark("navigationStart");
      performance.measure("name", "navigationStart", "navigationStart");
    });
  });
});

// ---------------------------------------------------------------------
// user-timing/user-timing-tojson.html (no document needed)
// ---------------------------------------------------------------------

file("user-timing/user-timing-tojson.html", () => {
  const keys = ["name", "entryType", "startTime", "duration"];

  test("Test toJSON() in PerformanceMark", () => {
    performance.mark("a");
    const markEntries = performance.getEntriesByType("mark");
    assert_equals(1, markEntries.length);
    const markEntry = markEntries[0];
    assert_equals(markEntry.entryType, "mark");
    assert_equals(typeof (markEntry.toJSON), "function");
    const markJSON = markEntry.toJSON();
    assert_equals(typeof (markJSON), "object");
    for (const key of keys) {
      assert_equals(markJSON[key], markEntry[key], `PerformanceMark ${key}`);
    }
  });

  test("Test toJSON() in PerformanceMeasure", () => {
    performance.measure("m");
    const measureEntries = performance.getEntriesByType("measure");
    assert_equals(1, measureEntries.length);
    const measureEntry = measureEntries[0];
    assert_equals(measureEntry.entryType, "measure");
    assert_equals(typeof (measureEntry.toJSON), "function");
    const measureJSON = measureEntry.toJSON();
    assert_equals(typeof (measureJSON), "object");
    for (const key of keys) {
      assert_equals(measureJSON[key], measureEntry[key], `PerformanceMeasure ${key}`);
    }
  });
});

// ---------------------------------------------------------------------
// The WPT documents whose checks need no document (window.performance is
// Forge's global performance)
// ---------------------------------------------------------------------

file("hr-time/timeOrigin.html", () => {
  const windowOrigin = performance.timeOrigin;

  test("Window timeOrigin is close to Date.now() when there is no system clock adjustment.", () => {
    const startTime = Date.now();
    assert_greater_than_equal(startTime + 30, windowOrigin, "Date.now() should be at least as large as the window timeOrigin.");
    const startNow = performance.now();
    assert_less_than_equal(startTime, windowOrigin + startNow + 30, "Date.now() should be close to window timeOrigin.");
  });
});

file("user-timing/invoke_without_parameter.html", () => {
  test("window.performance.mark() throws a TypeError exception when invoke without a parameter.", () => {
    assert_throws_js(TypeError, () => { globalThis.performance.mark(); });
  });

  test("window.performance.measure() throws a TypeError exception when invoke without a parameter.", () => {
    assert_throws_js(TypeError, () => { globalThis.performance.measure(); });
  });
});

file("user-timing/mark-measure-feature-detection.html", () => {
  test("Test PerformanceMark existence and feature detection", () => {
    assert_equals(typeof (PerformanceMark.prototype), "object");
    assert_true(PerformanceMark.prototype.hasOwnProperty("detail"), "User Timing Level 3");
    assert_equals(typeof (performance.mark("mark")), "object", "performance.mark should return an object in UserTiming L3.");
  });

  test("Test PerformanceMeasure existence and feature detection", () => {
    assert_equals(typeof (PerformanceMeasure.prototype), "object");
    assert_true(PerformanceMeasure.prototype.hasOwnProperty("detail"), "User Timing Level 3");
    assert_equals(typeof (performance.measure("measure")), "object", "performance.measure should return an object in UserTiming L3.");
  });
});

file("user-timing/mark_exceptions.html", () => {
  test("window.performance.mark() throws a TypeError exception.", () => {
    assert_throws_js(TypeError, () => {
      globalThis.performance.mark();
    });
  });
});

file("user-timing/measure-exceptions.html", () => {
  performance.mark("mark");

  test("Passing 51.15 as a mark to measure API should cause error.", () => {
    assert_throws_dom("SyntaxError", () => {
      performance.measure("measuring", 51.15, "mark");
    }, "Should throw");
  });

  test("Passing DoesNotExist as a mark to measure API should cause error.", () => {
    assert_throws_dom("SyntaxError", () => {
      performance.measure("measuring", "DoesNotExist", "mark");
    }, "Should throw");
  });
});

// ---------------------------------------------------------------------
// Forge's own checks
// ---------------------------------------------------------------------

file("Forge", () => {
  test("interface shapes", () => {
    for (const name of ["Performance", "PerformanceEntry", "PerformanceMark", "PerformanceMeasure",
                        "PerformanceObserver", "PerformanceObserverEntryList"]) {
      const desc = Object.getOwnPropertyDescriptor(globalThis, name);
      assert_true(desc.writable && desc.configurable && !desc.enumerable, `${name} global property`);
      assert_equals(Object.prototype.toString.call(globalThis[name].prototype), `[object ${name}]`, name);
    }
    assert_equals(Object.getPrototypeOf(Performance.prototype), EventTarget.prototype, "Performance extends EventTarget");
    assert_equals(Object.getPrototypeOf(Performance), EventTarget, "Performance's constructor");
    assert_equals(Object.getPrototypeOf(PerformanceMark.prototype), PerformanceEntry.prototype, "PerformanceMark");
    assert_equals(Object.getPrototypeOf(PerformanceMeasure.prototype), PerformanceEntry.prototype, "PerformanceMeasure");
    for (const name of ["now", "toJSON", "mark", "measure", "clearMarks", "clearMeasures", "getEntries",
                        "getEntriesByType", "getEntriesByName"]) {
      assert_true(Object.getOwnPropertyDescriptor(Performance.prototype, name).enumerable, name);
    }
    const origin = Object.getOwnPropertyDescriptor(Performance.prototype, "timeOrigin");
    assert_true(origin.enumerable && typeof origin.get === "function" && origin.set === undefined, "timeOrigin");
    const types = Object.getOwnPropertyDescriptor(PerformanceObserver, "supportedEntryTypes");
    assert_true(types.enumerable && typeof types.get === "function", "supportedEntryTypes is a static getter");
    assert_true(Object.isFrozen(PerformanceObserver.supportedEntryTypes), "supportedEntryTypes is frozen");
    assert_equals(PerformanceObserver.supportedEntryTypes, PerformanceObserver.supportedEntryTypes, "the same array");
    assert_equals(PerformanceObserver.supportedEntryTypes.join(), "mark,measure");
    assert_equals(PerformanceMark.length, 1, "PerformanceMark.length");
  });

  test("the performance global attribute is [Replaceable]", () => {
    const desc = Object.getOwnPropertyDescriptor(globalThis, "performance");
    assert_true(desc.enumerable && desc.configurable, "enumerable and configurable");
    assert_true(typeof desc.get === "function" && typeof desc.set === "function", "an accessor with a setter");
    assert_equals(desc.get.call(undefined), performance, "the getter with no this");
    assert_throws_js(TypeError, () => desc.get.call({}), "the getter on another object");
    assert_equals(performance, performance, "the same object");
    assert_true(Object.isFrozen(performance), "frozen, like navigator");
    const saved = performance;
    globalThis.performance = 42;
    const replaced = Object.getOwnPropertyDescriptor(globalThis, "performance");
    Object.defineProperty(globalThis, "performance", desc);
    assert_equals(replaced.value, 42, "assignment replaced the property");
    assert_true(replaced.writable && replaced.enumerable && replaced.configurable, "a data property");
    assert_equals(performance, saved, "restored");
  });

  test("illegal constructors and brand checks", () => {
    assert_throws_js(TypeError, () => new Performance(), "Performance");
    assert_throws_js(TypeError, () => new PerformanceEntry(), "PerformanceEntry");
    assert_throws_js(TypeError, () => new PerformanceMeasure(), "PerformanceMeasure");
    assert_throws_js(TypeError, () => new PerformanceObserverEntryList(), "PerformanceObserverEntryList");
    assert_throws_js(TypeError, () => PerformanceMark("x"), "PerformanceMark called without new");
    assert_throws_js(TypeError, () => new PerformanceMark(), "PerformanceMark with no name");
    assert_throws_js(TypeError, () => new PerformanceObserver(), "PerformanceObserver with no callback");
    assert_throws_js(TypeError, () => new PerformanceObserver({}), "a callback that is not a function");
    assert_throws_js(TypeError, () => Performance.prototype.now.call({}), "now");
    assert_throws_js(TypeError, () => Performance.prototype.mark.call(new EventTarget(), "x"), "mark");
    const getter = Object.getOwnPropertyDescriptor(PerformanceEntry.prototype, "name").get;
    assert_throws_js(TypeError, () => getter.call({}), "PerformanceEntry name");
    const detail = Object.getOwnPropertyDescriptor(PerformanceMark.prototype, "detail").get;
    assert_throws_js(TypeError, () => detail.call(performance.measure("x")), "a measure is not a mark");
    assert_throws_js(TypeError, () => performance.mark(), "mark with no name");
    assert_throws_js(TypeError, () => performance.measure(), "measure with no name");
    assert_throws_js(TypeError, () => performance.getEntriesByType(), "getEntriesByType with no type");
  });

  test("timeOrigin and now()", () => {
    const origin = performance.timeOrigin;
    assert_equals(typeof origin, "number");
    assert_approx_equals(origin + performance.now(), Date.now(), 100, "timeOrigin + now() is the current time");
    assert_equals(performance.toJSON().timeOrigin, origin, "toJSON");
    assert_equals(Object.keys(performance.toJSON()).join(), "timeOrigin", "toJSON keys");
    for (let i = 0; i < 20; i++) {
      const t = performance.now();
      assert_true(Math.abs(t * 10 - Math.round(t * 10)) < 1e-6, `now() is in steps of 0.1 ms: ${t}`);
    }
    assert_true(Math.abs(origin * 10 - Math.round(origin * 10)) < 1e-3, `timeOrigin is in steps of 0.1 ms: ${origin}`);
  });

  test("marks and measures", () => {
    performance.clearMarks();
    performance.clearMeasures();
    const a = performance.mark("a", { startTime: 10 });
    const b = performance.mark("b", { startTime: 5 });
    const a2 = performance.mark("a", { startTime: 20 });
    assert_equals(performance.getEntries().map((e) => e.startTime).join(), "5,10,20", "sorted by startTime");
    assert_equals(performance.getEntriesByName("a").length, 2, "two marks named a");
    assert_equals(performance.getEntriesByName("a", "measure").length, 0, "no measure named a");
    const m = performance.measure("m", "a", "b");
    assert_equals(m.startTime, 20, "the latest mark named a");
    assert_equals(m.duration, -15, "a measure may have a negative duration");
    const m2 = performance.measure("m2", { start: "b", duration: 2.5 });
    assert_equals(m2.duration, 2.5);
    assert_throws_js(TypeError, () => performance.measure("x", { start: 1, end: 2, duration: 1 }), "all three");
    assert_throws_js(TypeError, () => performance.measure("x", { detail: 1 }), "detail without start or end");
    assert_throws_js(TypeError, () => performance.measure("x", { duration: 1 }), "duration alone");
    assert_throws_js(TypeError, () => performance.measure("x", { start: NaN }), "a start that is not finite");
    assert_throws_js(TypeError, () => performance.mark("x", { startTime: Infinity }), "a startTime that is not finite");
    assert_equals(performance.measure("x", "a", 30).duration, 10, "a number end");
    performance.clearMarks("a");
    assert_equals(performance.getEntriesByType("mark").length, 1, "clearMarks(name)");
    assert_equals(performance.getEntriesByType("measure").length, 3, "clearMarks leaves measures");
    performance.clearMeasures();
    assert_equals(performance.getEntriesByType("mark")[0], b, "the same entry object");
    assert_equals(JSON.stringify(a.toJSON()), "{\"name\":\"a\",\"entryType\":\"mark\",\"startTime\":10,\"duration\":0}");
    assert_equals(a2.detail, null);
    for (const name of timingAttributes.slice(0, 3)) {
      assert_throws_js(TypeError, () => performance.measure("x", { start: name }), `${name} in a dictionary`);
      assert_throws_js(TypeError, () => performance.measure("x", "a", name), `${name} as the end`);
    }
    performance.clearMarks();
  });

});

// The asynchronous checks run alone, so no other check adds entries.
file("Forge: observers", () => {
  async_test("PerformanceObserver details", (t) => {
    const records = [];
    assert_throws_js(TypeError, () => new PerformanceObserver(() => {}).observe(), "no options");
    assert_throws_js(TypeError, () => new PerformanceObserver(() => {}).observe({}), "neither member");
    assert_throws_js(TypeError, () => new PerformanceObserver(() => {}).observe({ entryTypes: ["mark"], type: "mark" }),
                     "entryTypes and type");
    assert_throws_js(TypeError, () => new PerformanceObserver(() => {}).observe({ entryTypes: ["mark"], buffered: true }),
                     "entryTypes and buffered");
    assert_throws_js(TypeError, () => new PerformanceObserver(() => {}).observe({ entryTypes: "mark" }),
                     "entryTypes not a sequence");
    const switching = new PerformanceObserver(() => {});
    switching.observe({ type: "mark" });
    assert_throws_dom("InvalidModificationError", () => switching.observe({ entryTypes: ["measure"] }), "switching");
    switching.disconnect();
    // Unsupported types are ignored.
    new PerformanceObserver(t.step_func(() => { throw new Error("an observer of 'paint' was called"); }))
      .observe({ entryTypes: ["paint", "resource"] });
    const observer = new PerformanceObserver(t.step_func((list, obs, options) => {
      assert_equals(obs, observer, "the observer");
      assert_true(list instanceof PerformanceObserverEntryList, "the list");
      records.push(options);
      const names = list.getEntries().map((e) => e.name).join();
      if (records.length === 1) {
        assert_equals(options.droppedEntriesCount, 0, "droppedEntriesCount on the first call");
        assert_equals(names, "one,two", "both marks, in one call");
        assert_equals(list.getEntriesByName("two").length, 1, "getEntriesByName");
        assert_equals(list.getEntriesByType("measure").length, 0, "getEntriesByType");
        performance.mark("three");
        assert_equals(observer.takeRecords().map((e) => e.name).join(), "three", "takeRecords");
        assert_equals(observer.takeRecords().length, 0, "takeRecords empties the buffer");
        performance.mark("four");
      } else {
        assert_false("droppedEntriesCount" in options, "no droppedEntriesCount after the first call");
        assert_equals(names, "four", "the second call");
        observer.disconnect();
        performance.mark("five");
        setTimeout(t.step_func(() => {
          assert_equals(records.length, 2, "not called after disconnect");
          performance.clearMarks();
          t.done();
        }), 20);
      }
    }));
    observer.observe({ type: "mark" });
    performance.mark("one");
    performance.mark("two");
    assert_equals(records.length, 0, "the callback runs in a task of its own");
  });

});

file("Forge: observer exceptions", () => {
  async_test("an exception in a PerformanceObserver callback is reported", (t) => {
    const error = new Error("from the callback");
    let reported = null;
    const onError = (e) => {
      reported = e.error;
      e.preventDefault();
    };
    addEventListener("error", onError);
    let secondCalled = false;
    const first = new PerformanceObserver(() => { throw error; });
    const second = new PerformanceObserver(() => { secondCalled = true; });
    first.observe({ entryTypes: ["mark"] });
    second.observe({ entryTypes: ["mark"] });
    performance.mark("boom");
    setTimeout(t.step_func(() => {
      removeEventListener("error", onError);
      first.disconnect();
      second.disconnect();
      assert_equals(reported, error, "reported as an uncaught exception");
      assert_true(secondCalled, "the other observer still ran");
      performance.clearMarks();
      t.done();
    }), 20);
  });

});

file("Forge: more", () => {
  test("structured clone refuses performance objects", () => {
    for (const value of [performance, new PerformanceMark("x")]) {
      assert_throws_dom("DataCloneError", () => structuredClone(value), Object.prototype.toString.call(value));
    }
  });

  test("changing the built-ins does not change the timeline", () => {
    performance.clearMarks();
    let called = false;
    const savedSort = Array.prototype.sort;
    const savedPush = Array.prototype.push;
    Array.prototype.sort = function () { called = true; return this; };
    Array.prototype.push = function () { called = true; return 0; };
    Object.defineProperty(Array.prototype, "0", {
      set() { called = true; }, get() { return undefined; }, configurable: true,
    });
    Object.defineProperty(Object.prototype, "startTime", {
      get() { called = true; return 0; }, configurable: true,
    });
    let entries;
    try {
      performance.mark("y", { startTime: 2 });
      performance.mark("x", { startTime: 1 });
      entries = performance.getEntriesByType("mark");
    } finally {
      delete Array.prototype[0];
      delete Object.prototype.startTime;
      Array.prototype.sort = savedSort;
      Array.prototype.push = savedPush;
    }
    assert_equals(called, false, "no user code ran");
    assert_equals(Object.getOwnPropertyDescriptor(entries, "0").value.name, "x");
    performance.clearMarks();
  });
});

// Run the files one after another, each with a clear timeline.
(async () => {
  for (const { name, body } of files) {
    performance.clearMarks();
    performance.clearMeasures();
    filePending = [];
    try {
      body();
    } catch (e) {
      fail(name, e);
    }
    await Promise.all(filePending);
  }

  console.log(`performance done: ${checks} checks, ${failures} failed`);

  if (failures > 0) {
    Forge.exitCode = 1;
  }
})();
