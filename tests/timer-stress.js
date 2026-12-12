(() => {
    "use strict";

    const FANOUT = 16000;
    const REPEAT_COUNT = 8;
    const NESTED_COUNT = 128;
    const WATCHDOG_MS = 20000;
    const MAX_FAILURE_DETAILS = 5;

    let checks = 0;
    let failures = 0;
    let finished = false;
    let fanoutDone = false;
    let nestedDone = false;
    let repeatDone = false;

    const handles = new Array(FANOUT);
    const nestedHandles = new Array(NESTED_COUNT);
    const expected = [];
    const seen = new Uint8Array(FANOUT);
    const token = {};

    let watchdog;
    let interval;
    let fanoutBarrier;
    let nestedBarrier;
    let finalBarrier;

    let delivered = 0;
    let nestedDelivered = 0;
    let repetitions = 0;
    let microtasks = 0;
    let nestedScheduled = 0;

    function check(condition, message, actual, wanted) {
        ++checks;
        if (condition) {
            return;
        }

        ++failures;
        if (failures <= MAX_FAILURE_DETAILS) {
            console.error(
                "TIMER-STRESS FAIL",
                message,
                "actual:",
                actual,
                "expected:",
                wanted
            );
        }
    }

    function cleanup() {
        clearTimeout(watchdog);
        clearTimeout(fanoutBarrier);
        clearTimeout(nestedBarrier);
        clearTimeout(finalBarrier);
        clearInterval(interval);

        for (let i = 0; i < handles.length; ++i) {
            if (handles[i] !== undefined) {
                clearTimeout(handles[i]);
                handles[i] = undefined;
            }
        }

        for (let i = 0; i < nestedHandles.length; ++i) {
            if (nestedHandles[i] !== undefined) {
                clearTimeout(nestedHandles[i]);
                nestedHandles[i] = undefined;
            }
        }
    }

    function finish() {
        if (finished) {
            return;
        }

        finished = true;
        cleanup();

        if (failures !== 0) {
            throw new Error(
                "TIMER-STRESS FAIL: " + checks + " checks, " +
                failures + " failed"
            );
        }

        console.log("timer-stress done: " + checks + " checks, 0 failed");
    }

    function maybeFinish() {
        if (finished || !fanoutDone || !nestedDone || !repeatDone) {
            return;
        }

        if (finalBarrier !== undefined) {
            return;
        }

        finalBarrier = setTimeout(() => {
            check(delivered === expected.length,
                "final callback count", delivered, expected.length);
            check(nestedDelivered === NESTED_COUNT,
                "final nested callback count", nestedDelivered, NESTED_COUNT);
            check(microtasks === expected.length,
                "final microtask count", microtasks, expected.length);
            check(repetitions === REPEAT_COUNT,
                "self-cancelled interval count", repetitions, REPEAT_COUNT);
            finish();
        }, 0);
    }

    function cancelled(index) {
        return index % 7 === 0 || index % 19 === 3 ||
            index === FANOUT - 1;
    }

    function onNested(index, value) {
        nestedHandles[index] = undefined;

        check(arguments.length === 2,
            "nested argument count", arguments.length, 2);
        check(value === token,
            "nested argument identity", value === token, true);
        check(index === nestedDelivered,
            "nested callback order", index, nestedDelivered);

        ++nestedDelivered;
    }

    function scheduleNested() {
        const index = nestedScheduled++;
        nestedHandles[index] = setTimeout(onNested, 0, index, token);

        if (nestedScheduled === NESTED_COUNT) {
            nestedBarrier = setTimeout(() => {
                check(nestedDelivered === NESTED_COUNT,
                    "nested callback count", nestedDelivered, NESTED_COUNT);
                nestedDone = true;
                maybeFinish();
            }, 0);
        }
    }

    function onTimer(index, value, number, text) {
        const position = delivered++;

        check(arguments.length === 4,
            "positional argument count", arguments.length, 4);
        check(value === token,
            "object argument identity", value === token, true);
        check(number === index * 3 + 1,
            "numeric argument", number, index * 3 + 1);
        check(text === "timer",
            "string argument", text, "timer");
        check(index === expected[position],
            "callback order", index, expected[position]);
        check(microtasks === position,
            "microtask before next callback", microtasks, position);

        if (Number.isInteger(index) && index >= 0 && index < FANOUT) {
            handles[index] = undefined;

            check(!cancelled(index),
                "cancelled callback executed", index, "cancelled");
            check(seen[index] === 0,
                "duplicate callback", index, "unseen");

            seen[index] = 1;
        } else {
            check(false, "invalid callback index", index, "valid index");
        }

        Promise.resolve().then(() => {
            check(microtasks === position,
                "microtask order", microtasks, position);
            check(delivered === position + 1,
                "microtask checkpoint", delivered, position + 1);
            ++microtasks;
        });

        if (position < NESTED_COUNT) {
            scheduleNested();
        }
    }

    function onRepeat(value, number) {
        ++repetitions;

        check(arguments.length === 2,
            "interval argument count", arguments.length, 2);
        check(value === token,
            "interval argument identity", value === token, true);
        check(number === 42,
            "interval numeric argument", number, 42);
        check(repetitions <= REPEAT_COUNT,
            "interval fired after cancellation", repetitions, REPEAT_COUNT);

        if (repetitions >= REPEAT_COUNT) {
            clearInterval(interval);
            repeatDone = true;
            maybeFinish();
        }
    }

    watchdog = setTimeout(() => {
        check(false, "20s watchdog expired", delivered, expected.length);
        finish();
    }, WATCHDOG_MS);

    for (let i = 0; i < FANOUT; ++i) {
        handles[i] = setTimeout(onTimer, 0, i, token, i * 3 + 1, "timer");

        if (!cancelled(i)) {
            expected.push(i);
        }
    }

    for (let i = FANOUT - 1; i >= 0; --i) {
        if (cancelled(i)) {
            clearTimeout(handles[i]);
            handles[i] = undefined;
        }
    }

    check(expected.length >= 10000,
        "active high-fanout timer count", expected.length, "at least 10000");

    fanoutBarrier = setTimeout(() => {
        check(delivered === expected.length,
            "fanout callback count", delivered, expected.length);
        check(microtasks === expected.length,
            "fanout microtask count", microtasks, expected.length);
        check(nestedScheduled === NESTED_COUNT,
            "nested registration count", nestedScheduled, NESTED_COUNT);

        for (let i = 0; i < FANOUT; ++i) {
            const wanted = cancelled(i) ? 0 : 1;
            check(seen[i] === wanted,
                "delivery at index " + i, seen[i], wanted);
        }

        fanoutDone = true;

        if (nestedScheduled !== NESTED_COUNT) {
            finish();
            return;
        }

        maybeFinish();
    }, 0);

    interval = setInterval(onRepeat, 0, token, 42);
})();
