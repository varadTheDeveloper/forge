# Phase 10: web-standard APIs

Phase 10 adds the web APIs of the WinterTC Minimum Common API (decision
D13) that need no network: [WinterTC.md](WinterTC.md) tracks every entry.
Phase 11 adds `fetch` and the rest of the network APIs.

## 1. Order

Each step lands with its tests, its rows in `kavach/Ops.h`, its
declarations in `types/forge.d.ts` and its WinterTC.md rows (decision D20:
an entry is Ã¢Å“â€¦ only when tests cover it).

| Step | APIs | Notes |
|---|---|---|
| 10.1 | `DOMException`, `atob`, `btoa`, `TextEncoder`, `TextDecoder` | The architecture of section 2. Done: see HISTORY.md. |
| 10.2 | `EventTarget`, `Event`, `CustomEvent`, `ErrorEvent`, `PromiseRejectionEvent`, `reportError`, the global `error` / `unhandledrejection` / `rejectionhandled` events and `onÃ¢â‚¬Â¦` properties, `self`, `navigator.userAgent` (`"Forge"`) | Done: section 5. An uncaught error first fires `error` on the program's global; exit code 1 only if no listener cancels it (D28). |
| 10.3 | `AbortController`, `AbortSignal` (`abort`, `timeout`, `any`), the `signal` option of `addEventListener`; WPT coverage (section 4) | Section 6. WPT cases are transcribed and recorded, not run (D29, section 4). |
| 10.4 | `structuredClone`, `MessageChannel`, `MessagePort`, `MessageEvent` | Section 7. Clone through the engine's structured clone with Forge's callbacks; transfer of `ArrayBuffer` and `MessagePort`. |
| 10.5 | `URL`, `URLSearchParams` | Section 8. A WHATWG URL parser in portable C++ with IDNA from Forge's own Unicode tables, unit-tested and fuzzed like `runtime/Encoding`, and checked against WPT's URL data. |
| 10.5.2 | `URLPattern` | Section 9. The pattern compiler in `WebApis.js`, canonicalization through the 10.5 parser. |
| 10.6 | `performance` (`now`, `timeOrigin`, marks, measures, `PerformanceObserver`), `crypto` (`getRandomValues`, `randomUUID`, `subtle.digest`), `QuotaExceededError` | Section 10. `performance.now()` is coarsened to 0.1 ms (Spectre). Randomness and digests on Windows CNG (BCrypt), never a JS implementation. |
| 10.6.1 | `SubtleCrypto`: HMAC, AES (CTR, CBC, GCM, KW), HKDF, PBKDF2; `CryptoKey`; raw and JWK keys | Section 11 covers HMAC on CNG. AES-GCM is available on Windows. HKDF and PBKDF2 run on the worker pool. AES-CBC and AES-CTR are supported. AES-KW supports raw and JWK wrapping. |
| 10.6.2 | `SubtleCrypto`: ECDSA, ECDH, RSA (OAEP, PSS, PKCS1 v1.5), Ed25519, X25519; SPKI and PKCS8 keys | On CNG. |
| 10.7 | `Blob`, `File`, `FormData` | In-memory operations in section 12. |
| 10.8 | Streams (13 interfaces), `TextEncoderStream`, `TextDecoderStream`, `CompressionStream`, `DecompressionStream` | Compression uses zlib from the pinned engine. See section 13. |

## 2. Architecture (decision D27)

**D27. A web API is a built-in JavaScript file for its WebIDL surface over
C++ natives for its byte work; its globals are intrinsics.**

- **WebIDL in JavaScript.** Argument conversion, brand checks, prototypes,
  getters, constants and internal state are written in JavaScript
  (`runtime/WebApis.js`), which follows the WebIDL rules directly: classes
  with private fields, members made enumerable, `@@toStringTag`, global
  properties writable, configurable and (for interfaces) not enumerable.
  Writing this in JSAPI C++ would be several times longer and easier to
  get subtly wrong; the cost is that the script runs in each realm.
- **Byte work in C++.** Anything that loops over bytes or code units is
  portable C++ with no JSAPI (`runtime/Encoding.cpp` in 10.1), tested in
  both CI test jobs and fuzzed (rule R24), and reached through a
  **natives** object. The natives are passed to the script as an argument;
  they are never on a global, so no other script can reach them, and they
  trust nothing they are given (a wrong argument is a TypeError, never a
  crash).
- **Primordials.** `runtime/WebApis.cpp` runs the script in each realm
  right after `JS::InitRealmStandardClasses`, before any other script. The
  script captures every built-in it needs when called (`WeakMap.prototype.get`
  through `Function.prototype.call.bind`, `Object.defineProperty`, ...)
  and never uses the array iterator, so user code that replaces a built-in
  can neither break a web API nor observe its internals. WebIDL
  conversions (`ToString` of an argument, getters of an options object)
  do run user code, where the standards say so and nowhere else
  (CallSites.md).
- **Intrinsics.** The globals the script defines are walk roots for the
  lockdown (Phase 9.3) next to the engine's: in a package compartment they
  are frozen like `Array`, and one that crosses compartments is replaced by
  the receiving side's own, so `instanceof DOMException` works across
  compartments and no package can hold the program's `TextDecoder.prototype`.
  The op-table self-test (R2) still treats them as Forge's: each global has
  a `kavach/Ops.h` row (`Permission::None`).
- **Crossing compartments.** An instance crosses as an ordinary wrapper.
  Getters work through it (they run in the instance's compartment). A
  method called on another compartment's instance fails its brand check in
  the caller's compartment; the script then asks the `forward` native,
  which calls the instance's own compartment's member on the instance,
  with the arguments and the result crossing through the wrapper policy.
  This is what the engine does for its own built-ins (`Map.prototype.get`
  on a wrapper). It gives the caller exactly what holding the object
  already gives: object-capability semantics.
- **Errors.** Errors a web API throws are made by the `makeError` native,
  whose stack, file and line start at the first frame outside Forge's own
  scripts (source names starting with `forge:`), so an uncaught
  `DOMException` points at the user's line. A `DOMException` is a real
  `Error` object whose prototype is `DOMException.prototype`; its name,
  message and code live in a WeakMap, which console output reads from C++
  without running a getter (`GetDomExceptionFields`).
- **Kavach.** No 10.x API needs a permission. For the network APIs of
  Phase 11 the rule is: the Kavach decision is made by the function that
  creates the capability (`fetch()`, a `WebSocket` constructor), with the
  policy of the realm it runs in (D24), never by a method of the object it
  returns. Forwarding therefore cannot move a decision into another
  compartment.

Alternatives considered: JSAPI C++ for everything (more code, more places
to get WebIDL wrong, no benefit for security since the C++ would make the
same calls); SpiderMonkey's self-hosted code (not available to embedders);
taking a polyfill (`core-js`, Deno's or Node's JavaScript) (written
against other runtimes' internals, and not built to keep working after
user code changes the built-ins).

## 3. Phase 10.1

**Encodings (`runtime/Encoding.cpp`).** UTF-8 encode (lone surrogates
become U+FFFD) and `encodeInto`; the WHATWG UTF-8 decoder (each maximal
invalid subpart becomes one U+FFFD); the shared UTF-16 decoder (BE and LE);
the 28 single-byte encodings and x-user-defined, with tables generated by
`tools/gen-encoding-tables.py` from the standard's own index files (the
generated file records each index's identifier); WHATWG label lookup for
all 228 labels; forgiving-base64 decode and base64 encode. Streaming is
stateless: a decoder reports how many bytes it consumed, and `TextDecoder`
keeps the rest for the next call.

**Documented deviations (WinterTC.md):**

- The CJK multi-byte encodings (GBK, gb18030, Big5, EUC-JP, ISO-2022-JP,
  Shift_JIS, EUC-KR) are not decoded yet: their labels throw a
  `RangeError` that says so. They need large index tables and will come
  with a size budget.
- After a fatal decoding error, a `TextDecoder` starts a new stream (the
  standard leaves the rest of that stream's input queued).
- `atob` and `btoa` do not check their `this` value, like Node and Deno.

**Proof.** `tests/web-apis.js` (the WPT cases for these APIs, transcribed;
see section 4), `tests/web-uncaught.js`, the `webby` package of the
isolation test (crossing compartments both ways), `runtime/EncodingTest.cpp`,
`runtime/fuzz/EncodingFuzz.cpp`, and the web APIs in `tests/fuzz-natives.js`.
During development the encoders were also compared against Node's
TextDecoder and atob on random inputs, and every table difference was
checked against the WHATWG index (each was ICU departing from it).

## 4. Web Platform Tests (decision D29)

**D29. Forge checks its web APIs against WPT without running WPT code.**
Each WPT case is transcribed by hand into Forge's own tests and reviewed
like the rest of Forge's code; `tests/wpt/coverage.json` records, for one
pinned WPT commit, every subtest of every tracked WPT file and the Forge
check that covers it, or why it does not apply.

The first plan was to vendor a pinned subset of WPT (its test files and
`testharness.js`) and run it in CI through a small runner. It was dropped
in 10.3 because it would run third-party code, from a repository with
thousands of contributors, in CI and on the build machine. A harness
written by Forge would not change that: the test files are code too.
Transcription costs more effort per API, but what it gives up is small:

- **Exactness is kept.** `tools/wpt-coverage.py --check` (CI, offline)
  fails if the record names a Forge check that does not exist.
  `--upstream <clone>` reads a WPT clone as text (never running it) and
  lists every subtest not yet recorded, every recorded file that changed
  since the pin, and every file of a tracked directory that the record does
  not list; a maintainer runs it when moving the pin or adding an API.
- **WinterTC.md cites the record** (subtests covered, files that do not
  apply and why) instead of a runner's pass count.
- **Licensing.** Transcribed cases derive from WPT and stay under its
  3-Clause BSD License (`tests/wpt/LICENSE.md`).

The cases transcribed in 10.1 and 10.2 predate the record and are to be
added to it.

**Data files (10.5).** Some WPT files only loop over a JSON data file
(`url/resources/urltestdata.json` and the like, thousands of cases).
Those data files are vendored unchanged under `tests/wpt/url/resources/`:
they are data, read with `JSON.parse` and never executed, so D29 still
holds. The record lists each with its SHA-1 and the vendored path, and
`--check` fails if a vendored copy differs from the pinned file. The test
files that loop over the data are transcribed like any other (one Forge
check per WPT file, naming each failing case by its WPT subtest name).

## 5. Phase 10.2

**The global object is an EventTarget**, as a worker's global is: its
prototype is `EventTarget.prototype` (a SpiderMonkey global's prototype is
not immutable), its listeners live in the same WeakMap as every other
target's, and, as WebIDL says, an operation called with an undefined `this`
acts on the global object, so a bare `addEventListener("error", f)` works.
`self` (a [Replaceable] accessor), `navigator` (a frozen object whose
`userAgent` is `"Forge"`; `Navigator` itself is not a global) and the three
event handler attributes are own accessors of the global object. The
handlers follow the HTML rules: a handler's listener is added when it is
first set to an object and keeps its place when replaced; `onerror` gets
`(message, source, lineno, colno, error)` and cancels by returning true;
the others cancel by returning false.

**Dispatch** follows the DOM Standard for a target that is not a node: the
path is the target alone, so capturing listeners run first, then the
others, all at `AT_TARGET`; `once`, `passive`, `stopImmediatePropagation`,
listeners added or removed during dispatch, `handleEvent` looked up at each
dispatch, and `isTrusted` (an own, unforgeable accessor) all as specified.
An exception thrown by a listener is reported (below) and the dispatch goes
on.

**Uncaught errors and rejections (decision D28).**

**D28. Uncaught errors and unhandled rejections are events at the
program's global object only.** Every place where Forge used to end the
program for an uncaught exception (the main module, a timer, a microtask, a
signal listener, a top-level `await`), an event listener's exception and
`reportError()` now run the HTML "report an exception" steps: an
`ErrorEvent` (cancellable, trusted, its fields taken from the error report
without running script) is dispatched at the program's global object. Only
if no listener cancels it is the error printed and the exit code 1 (the
output is unchanged). Unhandled rejections likewise fire
`unhandledrejection`, and a rejection whose event was cancelled fires
`rejectionhandled` when it later gets a handler. An exception thrown by an
error listener itself is uncaught at once, with no second event. These
events are never dispatched at a package's global, even for a package's
own errors: packages in the shared pure compartment share one global, and
none of them may hide another's errors, so the error policy belongs to the
program. Why not per realm, as HTML would for separate windows: in Forge
the program is responsible for the whole process, and a package that
silently swallowed failures would be a supply-chain foothold.

When an error is not cancelled, the rest of the current task still runs
(the code after `dispatchEvent()` or `reportError()`), then the program
ends; Deno behaves the same way. A cancelled error in the main module's
top-level code lets the program go on with its timers and promises.

**Documented deviations (WinterTC.md):**

- An `Event` can be dispatched only at an `EventTarget` of its own
  compartment: the program cannot dispatch its own `Event` at a package's
  target (a `TypeError`). Listeners and dispatches across compartments
  otherwise work (a listener may belong to any compartment).
- `addEventListener`'s `signal` option arrived with `AbortSignal` (10.3,
  section 6).
- `Event.timeStamp` counts milliseconds since Forge started, in steps of
  0.1 ms (Spectre), the step browsers use without cross-origin isolation.

**Proof.** `tests/web-events.js` (36 groups: the WPT cases for these APIs,
transcribed, plus the global object, handlers, `reportError` and patched
built-ins), `tests/web-error-handled.js` (cancelled errors from a listener,
`reportError`, a top-level throw, a microtask and a timer; a cancelled
rejection handled later), `tests/web-error-unhandled.js` (a listener that
does not cancel; an exception inside an error listener), the `webby`
package (a program listener on a package's target; a package's rejection
seen only by the program), and the event APIs in `tests/fuzz-natives.js`.

## 6. Phase 10.3

**AbortController and AbortSignal** follow the DOM Standard: `abort()`
(the default reason is an `"AbortError"` DOMException), the static
`abort()`, `timeout()` and `any()`, `aborted`, `reason`,
`throwIfAborted()` and the `onabort` event handler. Aborting runs the
signal's abort algorithms and then fires a trusted `abort` event, and a
signal made by `AbortSignal.any()` (a dependent signal) is marked aborted
before any abort event fires, as the standard's "signal abort" steps say.
`AbortSignal.any()` of a dependent signal follows that signal's sources,
never the dependent signal itself, so chains stay one level deep.

`AbortSignal` is not written as `class ... extends EventTarget`: `super()`
would call whatever the class's prototype is at that moment, which user
code can change, and `timeout()` and `any()` must not run user code there.
The prototype chain is set by hand instead, and only `WebApis.js` can make
a signal (`new AbortSignal()` is a `TypeError`, as the standard says). The
same concern applied to 10.2: the `ErrorEvent` and `PromiseRejectionEvent`
Forge makes for an uncaught error or rejection reach `Event` through
`super()`. They are now made with the original parent in place
(`makeInternalEvent`), so reporting an error never runs user code there.

**The `signal` option of `addEventListener`.** An aborted signal adds
nothing; otherwise aborting it later removes the listener (one abort
algorithm per listener). Algorithms whose listener is already gone (after
`removeEventListener` or `once`) are dropped from time to time, so a
long-lived signal used for many short-lived listeners does not grow
without bound. `null` is a `TypeError`, as WebIDL says, since the member
is not nullable.

**Event handler attributes, for any target.** The handler rules of 10.2
(the listener is added when the handler is first set to an object and
keeps its place when replaced) now live in one place, keyed by target and
event type: the global object's `onerror`, `onunhandledrejection` and
`onrejectionhandled` and `AbortSignal`'s `onabort` all use it.

**`AbortSignal.timeout()` and internal timers.** The timeout is one of
Forge's timers in the signal's realm, flagged *internal* (forge.cpp,
`HostScheduleInternalTimer`): it does not keep the program running, as in
Node and Deno, and `clearTimeout()` cannot cancel it, so no code in the
same realm can stop a timeout by guessing its timer id. The event loop
stops when every pending timer is internal. A program that wants to wait
for a timeout keeps itself running with an ordinary timer or a promise it
is awaiting.

**Timer order.** Timeouts that are due together fire in the order they
were made, as WPT's `timeout.any.js` checks. Writing that test found that
forge-core's scheduler fired due timers in vector order, which removals
scrambled; `TimerScheduler::PopDue` now always fires the earliest due
timer next, ties broken by scheduling order (this also fixes `setTimeout`).

**Garbage collection of dependent signals.** The DOM Standard says a
source holds its dependent signals weakly, and a dependent signal that has
`abort` listeners or abort algorithms must stay alive while a source that
can abort it does. Forge links each dependent to each source with a small
record that both hold: the record holds the dependent through a `WeakRef`,
and also strongly while the dependent has listeners or algorithms. The
dependent holds a source of its own compartment through a `WeakRef`. So a
dependent that nobody can observe is collected even if its source lives on
(the usual pattern: a long-lived controller combined with a per-request
timeout), and one that has a listener lives exactly as long as a source
that can fire it. Links to dependents that are gone or aborted are dropped
from time to time.

**Signals across compartments.** A signal of another compartment is
accepted wherever a signal is (the `signal` option, `AbortSignal.any()`).
Its own compartment answers through hidden members of the `forward`
mechanism (`AbortSignal.~status`, `~reason`, `~follow`): they are in the
members table only, on no prototype, and never throw. Following a foreign
signal registers an abort algorithm of this compartment's in the signal's
own compartment; an exception from it is reported, not thrown into the
other compartment's abort. A dependent holds a foreign source strongly (a
`WeakRef` to a cross-compartment wrapper would not say whether the signal
itself is alive).

**Documented deviations (WinterTC.md):**

- A dependent signal that follows a signal of *another* compartment is
  aborted (algorithms and its `abort` event) while that source runs its
  abort algorithms, so before the source's own `abort` event; with a source
  of its own compartment the order is exactly the standard's.
- A program whose only pending work is an `AbortSignal.timeout()` ends
  without the timeout firing (as in Node and Deno). Browsers have no such
  notion.

**Proof.** `tests/web-abort.js` (59 checks: every subtest of WPT's
`dom/abort/` that a runtime without frames can run, and every case of
`AddEventListenerOptions-signal.any.js`, transcribed and recorded in
`tests/wpt/coverage.json` (46 subtests; 4 files need iframes or a browser's
garbage-collection hook); plus brand checks,
the members and their order, argument conversion, the handler rules,
reported listener errors, `clearTimeout` not cancelling a timeout, and
patched built-ins), `tests/web-abort-unref.js` (a pending timeout does not
keep the program running; the runner checks the run ends within 20 s), the
`webby` package (a program signal removing a package's listener and
followed by a package's `AbortSignal.any()`, and the reverse), and the
abort APIs in `tests/fuzz-natives.js`.

## 7. Phase 10.4

**Platform objects.** Every object a web API interface makes (an `Event`,
a `TextDecoder`, an `AbortSignal`, ...) is now of a class of its own
(`WebApis.cpp`, `kPlatformObjectClass`) instead of an ordinary object, as a
browser's platform objects are. Without this, the engine's structured
clone copies such an object as a plain object (usually `{}`), where HTML
says cloning a platform object that is not serializable is a
`DataCloneError`; Node and Deno have that gap. The constructors make the
object with `createPlatformObject(new.target.prototype)` (so subclasses
work), base classes keep their state in WeakMaps instead of private fields
(a base class's private fields would land on the discarded `this`), and
subclasses (`CustomEvent`, `MessageEvent`, ...) keep their private fields,
which JavaScript adds to whatever `super()` returns.

**structuredClone** is the engine's structured clone (SameProcess scope,
no shared memory) with Forge's callbacks (`kCloneCallbacks`): an object
the engine does not know (a platform object, the global object) is a
`DataCloneError`; a `MessagePort` of the serializing compartment that is
not detached can be transferred; errors become `DataCloneError`
DOMExceptions with a message per case. The engine reads the value with
ordinary `[[Get]]` (getters run once, in property order, as HTML says) and
creates the copy directly, running no user code. The serialized data lives
in a C++ object (`kCloneDataClass`) that only `WebApis.js` holds; its
finalizer frees it, including the contents of an `ArrayBuffer` transferred
into a message that is never read.

**MessageChannel and MessagePort** follow HTML's "message port post message
steps". A port's state (its entangled port, its message queue, whether it
is started, closed or transferred) is a record in `WebApis.js`; a port
object is a `kMessagePortClass` platform object, so the engine sends it to
the transfer callbacks. Transferring a port moves the record to a new
object (`internals.transferPort` / `adoptPort`, called by the callbacks)
and leaves the old object detached, with its listeners; queued messages
travel with the record, so order is kept across any number of transfers.
Each message is dispatched by a task of its own (`HostQueueTask`, a
zero-delay timer `clearTimeout` cannot cancel), after the previous one's
microtask checkpoint; a port queues one task at a time, so a burst of
messages costs one pending task. A message is deserialized in the port's
realm when it is dispatched (`messageerror` if that fails). `close()` stops
new messages and transfers but still dispatches the queued ones, and fires
no `close` event (HTML removed it; WPT checks there is none). A message
that nobody can receive (no entangled port, or one that transfers its own
target) is dropped after its transfers, and the ports it carried are
disentangled so their peers' messages are dropped too instead of piling
up.

**The event loop.** A queued message keeps the program running until it is
dispatched; a started port with nothing queued does not, since only code
of the same program can post to it, and once nothing else is pending none
will (Node keeps such a port alive until it is closed). `JsTimer` now has
two flags: `internal` (Forge's own; `clearTimeout` ignores it) and `unref`
(does not keep the loop running; `AbortSignal.timeout` only).

**Documented deviations (WinterTC.md):**

- A `DOMException` is an engine `Error` object, so it clones as a plain
  `Error` without its name and message. Fixing it needs DOMException to
  become a platform object with its own stack handling; noted for later.
- A port can be transferred only by code of its own compartment; messages
  and listeners work across compartments (the message is cloned through
  the wrapper, as a direct read would see it).
- An idle started port does not keep the program running (above).

**Proof.** `tests/web-clone.js` (the WPT structured clone battery,
transcribed under its own names, plus argument errors, values that cannot
be cloned, capability objects, Map/Set identity, getter order, the
DOMException deviation and patched built-ins), `tests/web-messaging.js`
(the WPT `webmessaging` and `message-channels` cases, transcribed, plus
argument handling, 1000 messages in order with a microtask checkpoint
between each, listeners staying with a transferred port's old object,
port order in `event.ports`, dropped messages disentangling their ports,
and patched built-ins), `tests/web-messaging-idle.js` (a queued message is
delivered, an idle port does not keep the program running), the `webby`
package (a package posting to the program's port and listening on one, a
package port that the program cannot transfer, a package cloning program
data), and the new APIs in `tests/fuzz-natives.js`. `tests/wpt/coverage.json`
now also records `webmessaging/` (the `.any.js` files and
`message-channels/`) and `html/webappapis/structured-clone/`.

## 8. Phase 10.5

**The parser** (`runtime/Url.h`, `runtime/Url.cpp`) is portable C++ with no
JSAPI: the URL Standard's basic URL parser as written (every state, the
state overrides the setters use, the "/." serialization rule, the opaque
path rule that encodes a space before `?` or `#`), the host parser
(domains, IPv4 with its hex and octal forms, IPv6 with compression and
embedded IPv4, opaque hosts), the percent-encode sets, the serializer,
origins, and the `application/x-www-form-urlencoded` parser and serializer.
Input is UTF-16, as JavaScript strings are, with lone surrogates as U+FFFD
(the APIs take USVString); every string of a URL record is ASCII. Queries
are always UTF-8: Forge has no documents in other encodings.

**IDNA** (`runtime/Idna.h`) is UTS #46 ToASCII with the URL Standard's
options (non-transitional, CheckBidi and CheckJoiners on, CheckHyphens,
UseSTD3ASCIIRules and VerifyDnsLength off) and RFC 3492 Punycode. Its
tables (`runtime/UnicodeTables.inc`: the IDNA mapping, canonical
decompositions and compositions, combining classes, bidi classes, joining
types, marks) are generated by `tools/gen-unicode-tables.py` from the
Unicode data the pinned engine carries for ICU (Unicode 17.0.0), so Forge's
hosts and the engine's `Intl` use one Unicode version, and no ICU API is
called. `runtime/Ucd.h` does the lookups and NFC; NFC was checked against
all of `NormalizationTest.txt` from the same data (1,195,148 comparisons)
and `runtime/UrlTest.cpp` keeps a sample. An ASCII domain is only
lowercased (the URL Standard's fast path), which is also what the WPT data
expects for ASCII input that UTS #46 would reject, such as `xn--a`.
Punycode is quadratic, so a label of more than 1024 code points that
needs it fails (DNS allows 63 octets per label).

**The JavaScript layer.** A `URL` object keeps only the eleven values of its
getters, which `urlParse` returns as an array. A setter calls `urlSet`,
which parses the current href again (a URL's href always parses back to the
same URL; `runtime/fuzz/UrlFuzz.cpp` checks this) and applies the setter in
C++, so the URL record never lives in JavaScript. As the standard says, a
setter that fails part-way keeps what it already changed (setting the host
to `example.com:invalid` changes the host and keeps the port).
`URLSearchParams` keeps its list in `WebApis.js`; the update steps send the
serialized list to `urlSetQuery`. After `search` is set, the list is parsed
from the stored query (tabs and newlines removed), which is what WPT's
stripping cases expect. The iterators are WebIDL default iterators, live
over the list; their prototype is a hidden intrinsic
(`runtime/Compartments.cpp`), so it is frozen in packages like the rest.

**Documented deviations (WinterTC.md):** IDNA uses the engine's Unicode
version (7 cases of the pinned WPT IDNA data come from a newer Unicode);
long Punycode labels are refused. `URL.createObjectURL()` registers a
Blob or File in a realm-local store under a new `blob:null/` URL.
`URL.revokeObjectURL()` releases that reference. The store is discarded
when the realm closes. Fetch integration is pending.

**Proof.** `runtime/UrlTest.cpp` (both CI test jobs) runs every case of the
vendored WPT data against the C++ parser, setters and getters directly
(16,127 checks), plus Punycode, NFC, form and origin cases;
`runtime/fuzz/UrlFuzz.cpp` checks that parsing never crashes, that a href
parses back to itself before and after any setter, that domain to ASCII is
idempotent, Punycode round-trips, NFC is idempotent and forms round-trip.
`tests/web-url-data.js` runs the same data through the JavaScript API
(4,388 cases), `tests/web-url.js` transcribes the other `url/*.any.js`
subtests and adds Forge's checks (interface shape, brand checks,
subclasses, iterators, patched built-ins, large inputs), and the `webby`
package uses URL objects across compartments both ways.
`tests/wpt/coverage.json` now tracks all of `url/`.

## 9. Phase 10.5.2

**URLPattern** follows the URL Pattern Standard: the tokenizer, the
pattern parser, the generation of a regular expression and of a
normalized pattern string, the constructor string parser, the processing
of a `URLPatternInit`, and matching (`test`, `exec`, the component getters,
`hasRegExpGroups`, the `ignoreCase` option).

**Where it runs.** The compiler is JavaScript in `WebApis.js`, next to the
`RegExp` objects it produces (flags `v`, or `vi` with `ignoreCase`). The
standard interleaves compiling with running regular expressions: whether a
pathname compiles as a hierarchical or an opaque path depends on matching
the compiled protocol pattern against the special schemes, also while a
constructor string is still being split. Keeping the compiler beside the
engine's `RegExp` avoids a C++-to-script round trip in the middle of
parsing; JavaScript is memory-safe, the code follows D27's rules (built-ins
captured at set-up, null-prototype records, no array iterator), and the
JS-reachable surface is fuzzed by `tests/fuzz-natives.js`. Component text
is canonicalized by the 10.5 C++ parser (`url::Canonicalize`, native
`urlCanonicalize`): each canonicalization step runs the URL parser with a
state override on a dummy URL, as the standard says; it is unit-tested in
`runtime/UrlTest.cpp` and fuzzed in `runtime/fuzz/UrlFuzz.cpp`.

**Regular expression groups** in a pattern are the caller's own regular
expressions and run in the engine like any `RegExp` the caller writes
(including their cost); Forge adds no limit, as browsers add none.

**Not implemented:** `URLPattern.compareComponent()` and `generate()`.
Both are tentative in WPT and not in the standard; WPT's tentative files
are recorded as not applicable.

**Proof.** `tests/web-urlpattern-data.js` runs every case of WPT's
`urlpatterntestdata.json` (369, vendored unchanged like the URL data)
through the API, with the checks of WPT's `urlpatterntests.js`;
`tests/web-urlpattern.js` transcribes the other `urlpattern/` subtests and
adds Forge's checks (interface shape, brand checks and argument errors,
groups and inputs, `ignoreCase`, canonicalization, patched built-ins,
structured clone); `runtime/UrlTest.cpp` checks each canonicalization; the
`webby` package uses patterns across compartments both ways.
`tests/wpt/coverage.json` now tracks all of `urlpattern/`.

## 10. Phase 10.6

**High Resolution Time.** `performance.now()` is the 0.1 ms monotonic
clock that `Event.timeStamp` already used (10.2), counted from the
program's start; `performance.timeOrigin` is the wall-clock time of that
start (milliseconds since the Unix epoch, also in 0.1 ms steps, read once
at start-up). 0.1 ms is the resolution browsers give to pages that are not
cross-origin isolated; Forge has no shared memory (study 15), so there is
no finer timer to build. `Performance` is an `EventTarget`, as the
standard says. The `performance` global is `[Replaceable]`; the object is
frozen in every realm, like `navigator` (its state is not on it).

**Performance Timeline and User Timing.** `mark`, `measure` (Level 3: the
options dictionary, `detail`, `duration`), `clearMarks`, `clearMeasures`,
`getEntries*`, `PerformanceMark` (constructible), `PerformanceMeasure`,
`PerformanceObserver` (with `type`, `entryTypes`, `buffered`,
`takeRecords`, `droppedEntriesCount`) and `PerformanceObserverEntryList`.
The supported entry types are `mark` and `measure`: Forge has no resource,
navigation, paint or event timing. The timeline is per realm (the program,
and each package compartment, has its own) and unbounded, as user timing
is in browsers; `clearMarks` and `clearMeasures` free it. `detail` is a
structured clone. A mark name that is a Navigation Timing attribute
(`navigationStart` and the others) throws a `TypeError` in `measure`,
because Forge's global is not a window: this is what the standard says for
workers, and WPT's worker tests check it.

**Randomness.** `crypto.getRandomValues()` and `randomUUID()` read the
operating system's generator: `BCryptGenRandom` with the system-preferred
RNG on Windows (`runtime/Crypto.cpp`), `getrandom()` elsewhere. There is no
user-space generator to seed or to fork. The checks follow the standard:
an integer typed array (else `TypeMismatchError`), at most 65536 bytes
(else `QuotaExceededError`, the new WebIDL `DOMException` subclass with
`quota` and `requested`).

**SubtleCrypto.digest** computes SHA-1, SHA-256, SHA-384 and SHA-512 with
CNG (`BCryptHashData`), never in JavaScript. The algorithm is normalized
first (names match ASCII case-insensitively; a non-ASCII letter never
matches), then the bytes are copied and hashed in one native call with no
script in between (WPT checks that a change to the buffer made by the
algorithm's `name` getter is seen, and one made after the call is not).
The promise settles in a task of its own, as the standard says. Elsewhere
than Windows, digests are not available yet (Forge builds on Windows only;
`runtime/CryptoTest.cpp` checks that it says so).

**The other SubtleCrypto operations** (`encrypt`, `sign`, `generateKey`,
`importKey`, `deriveBits` and the rest) exist with their WebIDL argument
counts and reject with a `NotSupportedError`, the error the standard gives
for an algorithm that does not support an operation, until 10.6.1 and
10.6.2 implement their algorithms on CNG. `CryptoKey` exists (no key can be
made yet). Forge is always a secure context, like other server runtimes,
so `crypto.subtle` and `randomUUID` are always present.

**Proof.** `tests/web-performance.js` transcribes `hr-time/` and
`user-timing/` (every file that needs no document or worker) and adds
Forge's checks (interface shapes, `[Replaceable]`, brand checks, 0.1 ms
steps, measures, observer details, an exception in an observer callback,
structured clone, patched built-ins); `tests/web-crypto.js` transcribes
`getRandomValues.any.js`, `randomUUID.https.any.js` and `digest/` (every
WPT digest vector, with the mutation and transfer variants) and adds
Forge's checks (`QuotaExceededError`, digest argument order and task
timing, the operations not supported yet, patched built-ins).
`runtime/CryptoTest.cpp` checks `runtime/Crypto` (FIPS 180-4 vectors on
Windows) in both CI test jobs; the fuzzer covers the new methods (the
`SubtleCrypto` ones must never throw synchronously); the `webby` package
uses marks, `getRandomValues` and `digest` across compartments.
`tests/wpt/coverage.json` now tracks `hr-time/`, `user-timing/` and
`WebCryptoAPI/digest/`.

## 11. Phase 10.6.1, HMAC keys

Generate HMAC keys or import them from raw bytes and JSON Web Keys
for the four SHA algorithms supported by digest. Generated keys default to
the hash block size. A partial final byte keeps its high bits. JWK import
checks the octet key type, canonical base64url, algorithm, allowed operations
and extractability. The engine supplies the base64url codec.
Import snapshots the exact BufferSource range. Each realm keeps
the bytes and usage flags in a private WeakMap. Public algorithm metadata
is descriptive only. A non-extractable key can sign or verify according
to its usages. Export always returns an independent copy.

Windows CNG computes each HMAC. Verification compares all bytes of
equal-length tags in native code. Test against RFC 4231 and RFC 2202,
including mismatches, usage enforcement, and mutation of caller buffers.

Run `node tests/manual/hmac-interop.mjs path/to/forge.exe` to compare
220 deterministic cases with Node across SHA block and padding boundaries.
The test also changes the last byte of each tag and checks for rejection.

### AES-GCM on Windows

Generate or import 128-, 192- or 256-bit keys for encryption and decryption.
Use a unique 12-byte IV per message under a given key. The Windows CNG path
supports 12 through 16 tag bytes, defaulting to 16. The output includes the
tag after the ciphertext. Authentication failure clears the output and
rejects with OperationError. Shorter tags and other IV lengths are outside
this implementation. Keys can be exported as raw bytes or JWK if extractable.

### Key wrapping on Windows

AES-KW uses RFC 3394 with a 64-bit integrity value. Raw payloads must be
at least 16 bytes and aligned to eight bytes. JWK exports use UTF-8 and
trailing spaces for alignment. AES-GCM, AES-CBC and AES-CTR can also wrap
keys. CBC and CTR alone provide no integrity protection. Wrapping and
unwrapping require separate key permissions from encryption and decryption.

### HKDF and PBKDF2

Derivation uses non-extractable raw base keys. The private record checks
the algorithm and deriveBits or deriveKey permission independently.
The runtime copies the inputs before dispatch to CNG on a worker. Only
the runtime thread holds JS roots and populates the output. The worker
completion resolves with a success flag to keep derived material private.
Shutdown releases pending jobs after joining the worker pool.

## 12. Phase 10.7, in-memory files and form entries

Blob snapshots caller-owned byte ranges. A slice shares private storage at
the correct offset, even when slicing another slice. Public byte reads
return copies. File adds a name and a modification timestamp. Neither API
opens a path. FormData holds an ordered list and its iterators observe
changes to that list. A package can wrap an application Blob as a File via
private forwarding operations that copy the bytes across compartments.

The runtime tests exercise all three interfaces, including a package
round trip. Structured cloning records an index into a message-local list
of immutable Blob data and File metadata. Deserialization creates fresh
objects while the engine preserves repeated references. Request and Response encode FormData as a multipart byte stream.
The encoder snapshots the fields and reads file slices in chunks of at
most 64 KiB. Form decoding buffers the body before parsing the parts.
The in-memory interfaces perform no network I/O.

## 13. Phase 10.8, default readable streams

Default controllers buffer chunks in a private FIFO. A waiting read takes
the next chunk directly. A stream schedules at most one active pull, with
another pull requested when demand changes during that call. Closing drains
the queue. Cancellation discards it. Reader release rejects pending reads
and preserves any unread chunks for the next reader.

Blob.stream() supplies independent chunks up to 64 KiB from private storage.
It supplies a byte stream for both default and BYOB readers.
The standalone readable-stream suite runs under both Node and Forge.

### Writable, transform and text streams

A writable holds queued and active chunks in its size accounting. It runs
one sink write at a time. Aborting signals the sink controller and waits
for active writes. Transform streams release backpressure when the
readable side pulls. A decoder retains incomplete byte sequences, and
an encoder holds a trailing high surrogate until the next nonempty chunk.

Pipes lock both sides, forward errors and support AbortSignal and the three
prevention options. Tee shares default chunks between two branch queues.
The source receives both cancellation reasons in branch order. The from
factory consumes synchronous and asynchronous iterators on demand.

### Byte streams

Byte controllers transfer the buffer behind an enqueued view. A BYOB
reader transfers its destination, keeps the original view type and offset,
and resolves on complete elements. The minimum read count is in elements.
Unaligned tails remain queued. Byte tee branches have independent storage.
The BYOB and stream lifecycle suites run with Node and the Windows build.

### Compression streams

Each transform owns a private zlib handle for gzip, deflate or deflate-raw.
The native step consumes up to 64 KiB and produces at most 32 KiB. JS
snapshots caller input before processing and waits for readable demand
between output blocks. The handle clears pointers into JS memory after
each step and ends on completion, error or finalization. Truncated streams
and trailing data reject. No separate system installation is needed.
