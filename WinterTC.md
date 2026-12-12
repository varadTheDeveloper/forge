# WinterTC Minimum Common API: Forge's status

The [Minimum Common Web API](https://min-common-api.proposal.wintertc.org/)
is the list of web APIs that server-side JavaScript runtimes agree to share,
so the same code runs on all of them. It is published by Ecma TC55
(WinterTC). Forge has adopted it as its target for web APIs (decision D13);
most entries arrive in Phases 10 and 11.

**Forge does not conform yet.** This table shows exactly where it stands. It
is updated whenever an entry changes. How the web APIs are built, and the
order of the rest of Phase 10: [PHASE10_DESIGN.md](PHASE10_DESIGN.md).

| Status | Meaning |
|---|---|
| ✅ Yes | Implemented in Forge and covered by Forge's tests |
| 🟡 Partial | Implemented with a documented gap |
| ⚙️ Engine | Provided by SpiderMonkey; not yet covered by Forge's tests |
| ❌ No | Not implemented yet; the phase that adds it is given |

**Summary (2026-11-19):** of the 25 global functions and properties, 14
are ✅, 2 are 🟡, 4 are ⚙️ and 5 are ❌. Of the 53 interfaces, 14 are ✅, 2
are 🟡, 10 are ⚙️ (all WebAssembly) and 27 are ❌. (The Phase 10.1 summary
counted `atob()` and `btoa()` as one entry; they are two.)

## Global functions and properties (§5.2)

| Entry | Status | Notes |
|---|---|---|
| `globalThis` | ✅ Yes | |
| `setTimeout()` | ✅ Yes | |
| `setInterval()` | ✅ Yes | |
| `clearTimeout()` | ✅ Yes | |
| `clearInterval()` | ✅ Yes | Added in Phase 8.2 |
| `queueMicrotask()` | ✅ Yes | |
| `console` | 🟡 Partial | `console.table` prints like `console.log` |
| `WebAssembly.compile()` | ⚙️ Engine | Can be turned off with `--disallow-wasm` |
| `WebAssembly.instantiate()` | ⚙️ Engine | |
| `WebAssembly.validate()` | ⚙️ Engine | |
| `WebAssembly.JSTag` | ⚙️ Engine | |
| `WebAssembly.compileStreaming()` | ❌ No | Needs `Response`; Phase 11 |
| `WebAssembly.instantiateStreaming()` | ❌ No | Needs `Response`; Phase 11 |
| `atob()`, `btoa()` | ✅ Yes | Phase 10.1 (forgiving-base64, WebIDL conversions, `InvalidCharacterError`) |
| `structuredClone()` | 🟡 Partial | Phase 10.4, on the engine's structured clone: supports `ArrayBuffer` and `MessagePort` transfer plus cloning of Blob, File and CryptoKey. Unsupported platform objects raise `DataCloneError`. Gap: a `DOMException` clones as an `Error` (below). WPT: [tests/wpt/coverage.json](tests/wpt/coverage.json) |
| `reportError()` | ✅ Yes | Phase 10.2 |
| `self` | ✅ Yes | Phase 10.2 |
| `navigator.userAgent` | ✅ Yes | Phase 10.2: `"Forge"` |
| `onerror`, `onunhandledrejection`, `onrejectionhandled` | ✅ Yes | Phase 10.2, with the `error`, `unhandledrejection` and `rejectionhandled` events on the global object (an `EventTarget`). An uncaught error or unhandled rejection ends the program with exit code 1 only if no listener cancels its event. |
| `performance` | ✅ Yes | Phase 10.6: High Resolution Time (`now()` in 0.1 ms steps, `timeOrigin`), User Timing Level 3 (marks, measures, `detail`), `PerformanceObserver`. WPT: every `hr-time/` and `user-timing/` subtest that needs no document or worker ([tests/wpt/coverage.json](tests/wpt/coverage.json)) |
| `crypto` | 🟡 Partial | Phase 10.6, on Windows CNG: `getRandomValues`, `randomUUID`, `subtle.digest` (SHA-1, SHA-256, SHA-384, SHA-512). Phase 10.6.1 adds HMAC generation, raw and JWK import/export, signing and verification, plus AES-GCM, AES-CBC, AES-CTR, AES-KW, HKDF and PBKDF2 |
| `fetch()` | ❌ No | Phase 11 |

The three `on…` properties, and `atob()` and `btoa()`, are listed
separately in the specification; the table groups them, so its 22 rows
count 25 entries.

## Interfaces (§5.1)

| Group | Interfaces | Status |
|---|---|---|
| WebAssembly | `Global`, `Instance`, `Memory`, `Module`, `Table`, `Tag`, `Exception`, `CompileError`, `LinkError`, `RuntimeError` | ⚙️ Engine |
| DOM | `Event`, `EventTarget` | ✅ Yes (Phase 10.2) |
| DOM | `AbortController`, `AbortSignal` | ✅ Yes (Phase 10.3): `abort`, `timeout`, `any`, `throwIfAborted`, `onabort`, and the `signal` option of `addEventListener`. WPT: all 46 subtests of `dom/abort/` and `AddEventListenerOptions-signal.any.js` that need no browser feature are covered ([tests/wpt/coverage.json](tests/wpt/coverage.json)) |
| HTML | `CustomEvent`, `ErrorEvent`, `PromiseRejectionEvent` | ✅ Yes (Phase 10.2) |
| HTML | `MessageChannel`, `MessageEvent`, `MessagePort` | ✅ Yes (Phase 10.4). WPT: every subtest of `webmessaging/message-channels/` and of the `webmessaging/*.any.js` files that needs no Blob, Worker or BroadcastChannel ([tests/wpt/coverage.json](tests/wpt/coverage.json)) |
| WebIDL | `DOMException` | ✅ Yes (Phase 10.1) |
| Encoding | `TextEncoder` | ✅ Yes (Phase 10.1) |
| Encoding | `TextDecoder` | 🟡 Partial (Phase 10.1): UTF-8, UTF-16LE/BE, all 28 single-byte encodings and x-user-defined; the CJK multi-byte encodings throw a `RangeError` for now |
| Encoding | `TextDecoderStream`, `TextEncoderStream` | 🟡 Partial (Phase 10.8). UTF-8 encoding and streaming decoding for the labels supported by TextDecoder. |
| URL | `URLSearchParams` | ✅ Yes (Phase 10.5) |
| URL | `URL` | 🟡 Partial (Phase 10.5): the whole URL Standard parser (IDNA with UTS #46, IPv4, IPv6, opaque hosts, every setter), `URL.parse`, `URL.canParse`, `searchParams`. `URL.createObjectURL()` and `revokeObjectURL()` use a realm-local Blob store. Fetch integration is pending. WPT: every case of `urltestdata.json`, `setters_tests.json`, `toascii.json` and the IDNA data, and every `url/*.any.js` subtest that needs no document or network access ([tests/wpt/coverage.json](tests/wpt/coverage.json)) |
| URL | `URLPattern` | ✅ Yes (Phase 10.5.2): constructor strings and `URLPatternInit`, base URLs, `test`, `exec`, `hasRegExpGroups`, `ignoreCase`. WPT: every case of `urlpatterntestdata.json` and every non-tentative `urlpattern/` subtest that needs no frame ([tests/wpt/coverage.json](tests/wpt/coverage.json)); the tentative `compareComponent` and `generate` are not implemented |
| File API | `Blob`, `File` | 🟡 Partial (10.7). Immutable bytes, slices, text, arrayBuffer, bytes and file metadata. Default and BYOB readers supported. Structured cloning and MessageChannel preserve Blob and File records. |
| XHR | `FormData` | 🟡 Partial (10.7). In-memory entries, File and Blob values, iteration. Multipart encoding supports streaming file slices. No DOM integration. |
| Streams | `ReadableStream` and its readers, controllers and BYOB request, `WritableStream` and its writer and controller, `TransformStream` and its controller, `ByteLengthQueuingStrategy`, `CountQueuingStrategy` (13 in all) | 🟡 Partial (10.8). Default readable, writable and transform streams, both queuing strategies, piping, tee, iterable input and async iteration. Includes byte controllers and BYOB readers. Full WPT coverage pending. |
| Compression | `CompressionStream`, `DecompressionStream` | 🟡 Partial (10.8). gzip, deflate and deflate-raw using the pinned zlib. |
| Web Crypto | `Crypto`, `CryptoKey`, `SubtleCrypto` | 🟡 Partial (Phase 10.6): `Crypto` in full; `SubtleCrypto.digest`; HMAC keys using SHA-1, SHA-256, SHA-384 or SHA-512 on Windows (Phase 10.6.1). AES-GCM supports 96-bit IVs and 96-128-bit tags in 8-bit increments. HKDF and PBKDF2 support raw base keys. AES-CBC uses PKCS#7 padding. AES-CTR supports 1 to 128 counter bits. AES-KW, GCM, CBC and CTR wrap and unwrap raw and JWK keys. Asymmetric algorithms remain pending. WPT: `getRandomValues.any.js`, `randomUUID.https.any.js` and every digest vector of `digest/` ([tests/wpt/coverage.json](tests/wpt/coverage.json)) |
| High Resolution Time | `Performance` | ✅ Yes (Phase 10.6), with `PerformanceEntry`, `PerformanceMark`, `PerformanceMeasure`, `PerformanceObserver` and `PerformanceObserverEntryList` (Performance Timeline, User Timing) |
| WebIDL | `QuotaExceededError` | ✅ Yes (Phase 10.6) |
| Fetch | `Headers`, `Request`, `Response` | 🟡 Partial (Phase 11). Standalone Headers with live sorted iteration and separate Set-Cookie values. In-memory Response supports byte streams, clone, JSON, Blob, text and URL-encoded form data. In-memory Request supports absolute URLs, dependent abort signals and streaming upload bodies. Network fetch and header guards for network requests remain pending. Both body types can decode multipart forms. |

## Planned documented deviations

The specification allows a runtime to deviate from a requirement for
technical or structural reasons, if the deviation is documented. Forge's:

- **Permissions.** An operation Kavach refuses (for example, `fetch` to a
  host that is not granted) fails with a `PermissionDenied` error. See
  [Kavach.md](Kavach.md).
- **No origin.** Like every server runtime, Forge has no web origin, so
  `fetch` cannot send an `Origin` header the way a browser does. The
  specification gives this as its own example.
- **Coarse timers.** `performance.now()` is coarsened to 0.1 ms, as
  browsers do for pages that are not cross-origin isolated, to make timing
  attacks harder (Phase 10.6).

## Documented deviations in what is implemented

- **TextDecoder encodings (Phase 10.1).** GBK, gb18030, Big5, EUC-JP,
  ISO-2022-JP, Shift_JIS and EUC-KR are not decoded yet; their labels throw
  a `RangeError` saying so. Every other encoding and label of the Encoding
  Standard is supported.
- **TextDecoder after a fatal error (Phase 10.1).** The decoder starts a
  new stream; the standard leaves the rest of the failed stream queued.
- **`atob` and `btoa` (Phase 10.1)** do not check their `this` value, as in
  Node and Deno.
- **Packages (Phase 10.1).** Inside a package the web API classes are
  frozen, like every other built-in there (PHASE9_DESIGN.md section 5).
- **Uncaught errors in packages (Phase 10.2).** The `error`,
  `unhandledrejection` and `rejectionhandled` events are dispatched only at
  the program's global object, also for a package's own errors; a
  package's global never receives them (PHASE10_DESIGN.md, D28).
- **Events across compartments (Phase 10.2).** An `Event` can be
  dispatched only at an `EventTarget` of its own compartment.
- **`AbortSignal.timeout()` (Phase 10.3)** does not keep the program
  running, as in Node and Deno: a program whose only pending work is a
  timeout ends without it firing. `clearTimeout()` cannot cancel it.
- **Signals across compartments (Phase 10.3).** A dependent signal
  (`AbortSignal.any()`) that follows a signal of another compartment is
  aborted before that source's own `abort` event fires; with a source of
  its own compartment the order is the standard's (PHASE10_DESIGN.md
  section 6).
- **`Event.timeStamp` (Phase 10.2)** has a resolution of 0.1 ms.
- **`DOMException` and `structuredClone` (Phase 10.4).** A `DOMException`
  is an engine `Error` object in Forge, so the engine clones it as a plain
  `Error` without its name and message; HTML says it clones as a
  `DOMException`.
- **MessagePorts across compartments (Phase 10.4).** Messages and
  listeners work across compartments, but a port can be transferred only
  by code of its own compartment (otherwise a `DataCloneError`).
- **Idle ports (Phase 10.4).** A message waiting to be delivered keeps the
  program running; a started port with nothing queued does not (in one
  program only running code can post to it). Node keeps a port with a
  listener alive until it is closed.
- **IDNA follows the engine's Unicode version (Phase 10.5).** Hosts are
  mapped with Unicode 17.0.0, the version of the engine's own `Intl`. The
  WPT IDNA data at Forge's pinned commit comes from a newer Unicode: its 7
  cases with code points that are unassigned in 17.0.0 (so disallowed)
  give a different result in Forge until the engine moves.
- **Long Punycode labels (Phase 10.5).** A host label of more than 1024
  code points that needs Punycode is refused (the URL is invalid).
  Punycode costs quadratic time, and DNS allows 63 octets per label, so no
  such host can be resolved anyway.
- **`blob:` URLs (Phase 10.5).** Until the blob URL store
  arrives, the origin of a `blob:` URL always comes from the
  URL in its path (an `http:` or `https:` one; otherwise `"null"`).
- **Navigation Timing names (Phase 10.6).** Forge's global is not a
  window, so `performance.measure()` with a Navigation Timing attribute
  (`navigationStart` and the others) as a mark throws a `TypeError`, as in
  a worker; `performance.timing` and `performance.navigation` do not exist.
- **Entry types (Phase 10.6).** `PerformanceObserver.supportedEntryTypes`
  is `["mark", "measure"]`: there is no resource, navigation, paint or
  event timing in a runtime with no document.
- **One timeline per realm (Phase 10.6).** The program and each package
  compartment have their own `performance` timeline; the `performance`
  and `crypto` objects are frozen.
- **Digests outside Windows (Phase 10.6).** `crypto.subtle.digest()` uses
  Windows CNG; Forge builds only on Windows, and elsewhere the digest
  rejects (the C++ test checks that it says so).

## Forge's own APIs

The specification allows extra APIs but asks runtimes to keep them few and
apart from the standard ones. Forge's extras live under one frozen `Forge`
namespace (`Forge.args`, `Forge.env`, `Forge.exit`, ...). The `fs` global
moves to `Forge.fs` in Phase 9 (decision D14).
