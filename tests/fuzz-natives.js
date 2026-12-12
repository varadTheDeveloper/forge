// Phase 8.4 (rule R24): a deterministic fuzzer for every native function
// Forge exposes to JavaScript (Phase 9.1: it runs as an ES module, like
// every program, and also covers import.meta.resolve; Phase 10.1: and the
// web APIs).
//
//   forge --allow-read=<scratch> --allow-write=<scratch> tests/fuzz-natives.js <scratch> [seed] [calls]
//
// Run it with the current folder set to <scratch> (the runtime test runner
// does), so relative paths stay inside the grant. It calls each native
// with adversarial values and checks, after every call:
//
//   1. Forge did not crash and the call either returned or threw an Error
//      (never a bare string or other odd value).
//   2. A Promise-returning fs function (Phase 10.6: or SubtleCrypto
//      operation) never threw synchronously.
//   3. Any `code` on an error is one of Forge's error codes.
//   4. Natives that promise never to run script code (everything except
//      print, the timer functions and the web APIs, see CallSites.md) did
//      not call a getter, a toString/valueOf, a Symbol.toPrimitive method
//      or a Proxy trap of any argument.
//
// The same seed gives the same calls, so a failure can be replayed by
// passing the seed it printed. Forge.exit is the one native left out
// (it ends the program by design). Callbacks given to timers,
// queueMicrotask and signal listeners never throw, so no uncaught
// exception can end the run early.
//
// Prints "fuzz done" at the end; any problem is printed as a line starting
// with "FUZZ VIOLATION" and makes the exit code 1.

"use strict";

const scratch = Forge.args[0];
const seed = Forge.args[1] !== undefined ? Number(Forge.args[1]) >>> 0 : 0x5eed2026;
const totalCalls = Forge.args[2] !== undefined ? Number(Forge.args[2]) : 4000;

if (typeof scratch !== "string") {
  throw new Error("usage: fuzz-natives.js <scratch folder> [seed] [calls]");
}

// ------------------------------------------------------------ helpers ----

// mulberry32: small, fast and deterministic.
let state = seed;
function random() {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (list) => list[Math.floor(random() * list.length)];
const chance = (p) => random() < p;

const out = (text) => Forge.stdout.write(text + "\n");
const violations = [];
function violation(text) {
  if (violations.length < 50) {
    violations.push(text);
  }
}

// Every time script code runs because a native touched an argument, this
// counter goes up.
let tripped = 0;
let callbackRuns = 0;
const SENTINEL = { fuzzSentinel: true };
const countAndReturn = (value) => () => { tripped++; return value; };
const countAndThrow = () => { tripped++; throw SENTINEL; };

// A Proxy handler that counts every trap the engine looks up.
const countingHandler = new Proxy({}, {
  get(_target, trap) {
    tripped++;
    return Reflect[trap];
  },
});
const counting = (target) => new Proxy(target, countingHandler);

const ERROR_CODES = new Set([
  "Unknown", "InvalidArgument", "InvalidOperation", "NotSupported", "NotImplemented",
  "NotFound", "AlreadyExists", "PermissionDenied", "Busy", "Timeout", "Cancelled",
  "EndOfFile", "IOError", "OutOfMemory", "BufferTooSmall", "Overflow", "Underflow",
  "InvalidData", "ParseError", "PlatformError",
]);

// ------------------------------------------------------------- values ----

const safeFunctions = [
  () => { callbackRuns++; },
  function named() { callbackRuns++; },
  async function asyncSafe() { callbackRuns++; },
  function* generator() { callbackRuns++; },
];
safeFunctions.push(safeFunctions[1].bind(null, 1));
safeFunctions.push(counting(function proxied() { callbackRuns++; }));
const SAFE = new Set(safeFunctions);

function detachedBuffer() {
  const buffer = new ArrayBuffer(8);
  if (typeof buffer.transfer === "function") {
    buffer.transfer();
  }
  return buffer;
}

function detachedView() {
  const view = new Uint8Array(new ArrayBuffer(8));
  if (typeof view.buffer.transfer === "function") {
    view.buffer.transfer();
  }
  return view;
}

function lengthTrackingView() {
  try {
    const buffer = new ArrayBuffer(4, { maxByteLength: 64 });
    const view = new Uint8Array(buffer);
    buffer.resize(16);
    return view;
  } catch {
    return new Uint8Array(4);
  }
}

function cyclic() {
  const a = { name: "a" };
  a.self = a;
  a.list = [a, { back: a }];
  return a;
}

function deepArray(depth) {
  let v = [];
  for (let i = 0; i < depth; i++) {
    v = [v];
  }
  return v;
}

function accessorError() {
  const e = new Error("plain");
  Object.defineProperty(e, "message", { get: countAndThrow, configurable: true });
  Object.defineProperty(e, "stack", { get: countAndThrow, configurable: true });
  Object.defineProperty(e, "name", { get: countAndThrow, configurable: true });
  return e;
}

class TrapMap extends Map {
  forEach() { tripped++; }
  entries() { tripped++; return [][Symbol.iterator](); }
  get size() { tripped++; return 99; }
}

class WithGetter {
  get secret() { tripped++; return "x"; }
}

function trappedArray() {
  const a = [1, 2, 3];
  Object.defineProperty(a, 1, { get: countAndThrow, enumerable: true });
  return a;
}

function trappedTypedArray() {
  const u = new Uint8Array(4);
  Object.defineProperty(u, "length", { get: countAndReturn(1e9) });
  Object.defineProperty(u, "byteLength", { get: countAndReturn(1e9) });
  return u;
}

function fakeBytes() {
  return Object.defineProperties({}, {
    length: { get: countAndReturn(3), enumerable: true },
    0: { get: countAndReturn(65), enumerable: true },
    buffer: { get: countAndReturn(new ArrayBuffer(3)) },
  });
}

function revokedProxy() {
  const r = Proxy.revocable({}, {});
  r.revoke();
  return r.proxy;
}

const rejected = Promise.reject(new Error("pool rejection"));
rejected.catch(() => {});

const tripwires = [
  { toString: countAndThrow },
  { toString: countAndReturn("forge-fuzz-from-toString") },
  { valueOf: countAndThrow, toString: countAndThrow },
  { [Symbol.toPrimitive]: countAndReturn("C:\\Windows\\win.ini") },
  { [Symbol.toPrimitive]: countAndReturn(5) },
  Object.defineProperty({}, "recursive", { get: countAndReturn(true), enumerable: true }),
  Object.defineProperty({}, "withFileTypes", { get: countAndReturn(true), enumerable: true }),
  Object.defineProperty({}, Symbol.toStringTag, { get: countAndThrow }),
  Object.defineProperty({}, "constructor", { get: countAndThrow }),
  counting({}),
  counting({ recursive: true, withFileTypes: true }),
  counting([1, 2, 3]),
  counting(new Uint8Array(4)),
  counting(new Map([[1, 2]])),
  counting(new Error("proxied error")),
  accessorError(),
  new TrapMap([[1, { a: 1 }]]),
  new WithGetter(),
  trappedArray(),
  trappedTypedArray(),
  fakeBytes(),
  (() => { const d = new Date(0); d.toString = countAndThrow; d.toISOString = countAndThrow; return d; })(),
  (() => { const r = /x/g; Object.defineProperty(r, "source", { get: countAndThrow }); return r; })(),
];

const smallStrings = [
  "", "a", " ", ".", "..", "\0", "a\0b", "\uD800", "\uDFFF\uD800", "caf\u00e9 \u{1F525}",
  "%s %d %i %f %o %O %c %%", "%", "%%%", "%s", "\n\r\t", "\u202Eevil", "C:", "C:\\",
  "con", "NUL.txt", "a:b", "x::$DATA", "trailing.", "trailing ", "*", "?", "<>|\"",
  "\\\\?\\C:\\Windows", "\\\\.\\PhysicalDrive0", "\\\\127.0.0.1\\c$\\x", "\\??\\C:\\x",
  "GLOBALROOT", "\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1", "../outside", "..\\..\\..",
  "/", "\\", "//", "C:file", ".git", "forge.json", "FORGE.LOCK", "GIT~1",
];

const bigStrings = [
  "x".repeat(300), "a\\".repeat(200), "\u00e9".repeat(5000), "y".repeat(40000),
];

const numbers = [
  0, -0, 1, -1, 0.5, NaN, Infinity, -Infinity, 255, 256, 2 ** 31 - 1, 2 ** 31,
  2 ** 32, 2 ** 53, Number.MAX_VALUE, Number.MIN_VALUE,
];

const others = [
  undefined, null, true, false, 0n, -1n, 2n ** 64n, Symbol(), Symbol("desc"),
  Symbol.iterator, [], [1, [2, [3]]], {}, Object.create(null), cyclic(), deepArray(3000),
  new Error("an error"), new TypeError("type"), new AggregateError([new Error("inner")], "agg"),
  /re/g, new Date(0), new Date(NaN), new Map([[1, { a: 1 }]]), new Set([1, "two"]),
  new WeakMap(), new WeakRef({}), new DataView(new ArrayBuffer(4)), new Float64Array([NaN, -0]),
  new BigInt64Array(2), new Uint8Array(0), new Uint8Array([104, 105]), new ArrayBuffer(8),
  detachedBuffer(), detachedView(), lengthTrackingView(), new Uint16Array(3),
  Promise.resolve(1), rejected, revokedProxy(), class K {}, Math, JSON, Reflect,
  globalThis, Forge, fs, console, Forge.args,
  ...safeFunctions,
];

const bigValues = [new Uint8Array(1 << 20), new ArrayBuffer(1 << 18), ...bigStrings];

const outputPool = [...smallStrings, ...numbers, ...others, ...tripwires];
const fullPool = [...outputPool, ...bigValues];

// Paths relative to the scratch folder (the current folder).
const pathPool = [
  "f0", "f1", "f2.txt", "d0", "d0/sub", "d0/sub/f.txt", "d1", "d1/x", ".", "./f0",
  "d0/../f1", "D0/SUB", "f0/", "new-folder/a/b",
  scratch, scratch + "\\f0", scratch + "/d0/sub",
];

const optionPool = [
  undefined, {}, { recursive: true }, { recursive: false }, { withFileTypes: true },
  { recursive: 1 }, { recursive: "yes" }, Object.create({ recursive: true }),
  Object.assign(Object.create(null), { recursive: true }), null, 1, "utf8",
  ...tripwires.slice(5, 11),
];

function anyValue(output) {
  return pick(output ? outputPool : fullPool);
}

function pathValue() {
  if (chance(0.6)) {
    return pick(pathPool);
  }
  return chance(0.6) ? pick(smallStrings) : anyValue(false);
}

function callbackValue() {
  const v = chance(0.6) ? pick(safeFunctions) : anyValue(true);
  // Never hand a throwing callable to something that will call it later.
  return typeof v === "function" && !SAFE.has(v) ? pick(safeFunctions) : v;
}

// ------------------------------------------------------------ natives ----

// Collected by walking the objects, so a native added later is fuzzed
// without changing this file.
const natives = [];

function collect(object, prefix) {
  for (const key of Object.getOwnPropertyNames(object)) {
    const d = Object.getOwnPropertyDescriptor(object, key);
    const name = prefix + key;

    if (name === "Forge.exit") {
      continue;
    }

    if (typeof d.value === "function") {
      natives.push({ name, fn: d.value, self: object });
    } else if (prefix === "Forge." && d.value && typeof d.value === "object" &&
               !Array.isArray(d.value)) {
      collect(d.value, name + ".");
    }
  }
}

collect(fs, "fs.");
collect(console, "console.");
collect(Forge, "Forge.");
for (const g of ["setTimeout", "setInterval", "clearTimeout", "clearInterval",
                 "queueMicrotask", "print"]) {
  natives.push({ name: g, fn: globalThis[g], self: globalThis });
}
natives.push({ name: "Forge.exitCode=", fn(v) { Forge.exitCode = v; }, self: undefined });
// Phase 9.1: this file is a module, so import.meta.resolve is reachable.
natives.push({ name: "import.meta.resolve", fn: import.meta.resolve, self: import.meta });

// Phase 10.1: the web APIs (runtime/WebApis.js) and the natives behind
// them. A brand check, a WebIDL conversion and the byte work all run on
// every call; `self` is sometimes another value, which must give a
// TypeError.
const webEncoder = new TextEncoder();
const webDecoders = [new TextDecoder(), new TextDecoder("utf-16le"),
                     new TextDecoder("windows-1252", { fatal: true }),
                     new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })];
const WEB = ["atob", "btoa", "TextEncoder.encode", "TextEncoder.encodeInto", "TextDecoder.decode",
             "new TextDecoder", "new DOMException",
             // Phase 10.2 (reportError is left out: an uncancelled report ends
             // the run, by design)
             "EventTarget.addEventListener", "EventTarget.removeEventListener",
             "EventTarget.dispatchEvent", "new Event", "new CustomEvent", "new ErrorEvent",
             "new PromiseRejectionEvent",
             // Phase 10.3
             "AbortSignal.abort", "AbortSignal.timeout", "AbortSignal.any",
             "AbortSignal.throwIfAborted", "AbortController.abort", "new AbortController",
             // Phase 10.4
             "structuredClone", "MessagePort.postMessage", "MessagePort.start", "MessagePort.close",
             "new MessageChannel", "new MessageEvent",
             // Phase 10.5
             "new URL", "URL.parse", "URL.canParse", "URL.href=", "URL.host=", "URL.pathname=",
             "URL.search=", "URL.hash=", "URL.toString", "new URLSearchParams", "URLSearchParams.append",
             "URLSearchParams.delete", "URLSearchParams.set", "URLSearchParams.sort",
             "URLSearchParams.forEach", "URLSearchParams.toString",
             // Phase 10.5.2
             "new URLPattern", "URLPattern.test", "URLPattern.exec",
             // Phase 10.6
             "Performance.now", "Performance.mark", "Performance.measure", "Performance.clearMarks",
             "Performance.clearMeasures", "Performance.getEntriesByName", "new PerformanceMark",
             "new PerformanceObserver", "PerformanceObserver.observe", "PerformanceObserver.takeRecords",
             "Crypto.getRandomValues", "Crypto.randomUUID", "SubtleCrypto.digest", "SubtleCrypto.importKey",
             "SubtleCrypto.encrypt", "SubtleCrypto.decrypt", "new Blob", "new File", "Blob.slice",
             "FormData.append", "FormData.set", "FormData.get", "FormData.getAll", "FormData.has", "FormData.delete",
             "SubtleCrypto.exportKey", "SubtleCrypto.generateKey", "SubtleCrypto.sign", "SubtleCrypto.verify",
             "new QuotaExceededError"];
natives.push({ name: "atob", fn: atob, self: globalThis });
natives.push({ name: "btoa", fn: btoa, self: globalThis });
natives.push({ name: "TextEncoder.encode", fn: TextEncoder.prototype.encode, self: webEncoder });
natives.push({ name: "TextEncoder.encodeInto", fn: TextEncoder.prototype.encodeInto, self: webEncoder });
for (const decoder of webDecoders) {
  natives.push({ name: "TextDecoder.decode", fn: TextDecoder.prototype.decode, self: decoder });
}
natives.push({ name: "new TextDecoder", fn(...a) { return new TextDecoder(...a); }, self: undefined });
natives.push({ name: "new DOMException", fn(...a) { return new DOMException(...a); }, self: undefined });
// A listener the fuzzer adds may be an object with no callable handleEvent;
// dispatching to it reports a TypeError, which is cancelled here (an
// uncancelled report would end the run by design).
let reportedErrors = 0;
addEventListener("error", (e) => { reportedErrors++; e.preventDefault(); });
const webTarget = new EventTarget();
for (const method of ["addEventListener", "removeEventListener", "dispatchEvent"]) {
  natives.push({ name: `EventTarget.${method}`, fn: EventTarget.prototype[method], self: webTarget });
}
natives.push({ name: "new Event", fn(...a) { return new Event(...a); }, self: undefined });
natives.push({ name: "new CustomEvent", fn(...a) { return new CustomEvent(...a); }, self: undefined });
natives.push({ name: "new ErrorEvent", fn(...a) { return new ErrorEvent(...a); }, self: undefined });
natives.push({ name: "new PromiseRejectionEvent", fn(...a) { return new PromiseRejectionEvent(...a); },
               self: undefined });
// Phase 10.3: signals, some of them followed by others (AbortSignal.any)
// and used to remove the fuzzer's listeners.
const webControllers = [new AbortController(), new AbortController(), new AbortController()];
const webSignals = [webControllers[0].signal, webControllers[1].signal,
                    AbortSignal.any([webControllers[0].signal, webControllers[2].signal]),
                    AbortSignal.abort("fuzz"), AbortSignal.timeout(5)];
for (const method of ["abort", "timeout", "any"]) {
  natives.push({ name: `AbortSignal.${method}`, fn: AbortSignal[method], self: AbortSignal });
}
for (const signal of webSignals) {
  natives.push({ name: "AbortSignal.throwIfAborted", fn: AbortSignal.prototype.throwIfAborted,
                 self: signal });
}
for (const controller of webControllers) {
  natives.push({ name: "AbortController.abort", fn: AbortController.prototype.abort, self: controller });
}
natives.push({ name: "new AbortController", fn() { return new AbortController(); }, self: undefined });
// Phase 10.4: structured clone and ports (some started, so messages are
// delivered to the fuzzer's listeners while it runs).
const webChannels = [new MessageChannel(), new MessageChannel()];
const webPorts = [webChannels[0].port1, webChannels[0].port2, webChannels[1].port1, webChannels[1].port2];
webChannels[0].port2.onmessage = () => {};
webChannels[1].port2.start();
natives.push({ name: "structuredClone", fn: structuredClone, self: globalThis });
for (const port of webPorts) {
  for (const method of ["postMessage", "start", "close"]) {
    natives.push({ name: `MessagePort.${method}`, fn: MessagePort.prototype[method], self: port });
  }
}
natives.push({ name: "new MessageChannel", fn() { return new MessageChannel(); }, self: undefined });
natives.push({ name: "new MessageEvent", fn(...a) { return new MessageEvent(...a); }, self: undefined });
// Phase 10.5: URL and URLSearchParams (setters as functions, so `self` can
// be another value too).
const webUrls = [new URL("https://user:pw@example.com:8080/a/b?x=1#f"), new URL("file:///C:/dir/x"),
                 new URL("data:text/plain,hi"), new URL("sc://h/p?q")];
const webParams = [new URLSearchParams("a=1&b=2"), webUrls[0].searchParams, webUrls[3].searchParams];
natives.push({ name: "new URL", fn(...a) { return new URL(...a); }, self: undefined });
natives.push({ name: "URL.parse", fn: URL.parse, self: URL });
natives.push({ name: "URL.canParse", fn: URL.canParse, self: URL });
for (const url of webUrls) {
  for (const setter of ["href", "host", "pathname", "search", "hash"]) {
    natives.push({ name: `URL.${setter}=`, fn: Object.getOwnPropertyDescriptor(URL.prototype, setter).set, self: url });
  }
  natives.push({ name: "URL.toString", fn: URL.prototype.toString, self: url });
}
natives.push({ name: "new URLSearchParams", fn(...a) { return new URLSearchParams(...a); }, self: undefined });
// Phase 10.5.2: URLPattern.
const webPatterns = [new URLPattern({ pathname: "/a/:id(\\d+)" }), new URLPattern("https://*.example.com/*"),
                     new URLPattern({ hostname: "{:sub.}?h" }, { ignoreCase: true })];
natives.push({ name: "new URLPattern", fn(...a) { return new URLPattern(...a); }, self: undefined });
for (const pattern of webPatterns) {
  natives.push({ name: "URLPattern.test", fn: URLPattern.prototype.test, self: pattern });
  natives.push({ name: "URLPattern.exec", fn: URLPattern.prototype.exec, self: pattern });
}
for (const params of webParams) {
  for (const method of ["append", "delete", "set", "sort", "forEach", "toString"]) {
    natives.push({ name: `URLSearchParams.${method}`, fn: URLSearchParams.prototype[method], self: params });
  }
}
// Phase 10.6: performance and crypto. The SubtleCrypto operations return
// promises and must never throw synchronously (WebIDL).
for (const method of ["now", "mark", "measure", "clearMarks", "clearMeasures", "getEntriesByName"]) {
  natives.push({ name: `Performance.${method}`, fn: Performance.prototype[method], self: performance });
}
natives.push({ name: "new PerformanceMark", fn(...a) { return new PerformanceMark(...a); }, self: undefined });
natives.push({ name: "new PerformanceObserver", fn(...a) { return new PerformanceObserver(...a); }, self: undefined });
const webObserver = new PerformanceObserver(() => {});
for (const method of ["observe", "takeRecords"]) {
  natives.push({ name: `PerformanceObserver.${method}`, fn: PerformanceObserver.prototype[method], self: webObserver });
}
for (const method of ["getRandomValues", "randomUUID"]) {
  natives.push({ name: `Crypto.${method}`, fn: Crypto.prototype[method], self: crypto });
}
for (const method of ["digest", "importKey", "exportKey", "generateKey", "sign", "verify", "encrypt", "decrypt"]) {
  natives.push({ name: `SubtleCrypto.${method}`, fn: SubtleCrypto.prototype[method], self: crypto.subtle });
}
natives.push({ name: "new QuotaExceededError", fn(...a) { return new QuotaExceededError(...a); }, self: undefined });

// These may run script code by design (CallSites.md): print converts with
// ToString and the timer functions convert the delay or id with ToNumber;
// the web APIs run WebIDL conversions (ToString, dictionary members).
const MAY_RUN_SCRIPT = new Set(["print", "setTimeout", "setInterval", "clearTimeout",
                                "clearInterval", ...WEB]);
const OUTPUT = (name) => name.startsWith("console.") || name === "print" ||
                         name.startsWith("Forge.stdout") || name.startsWith("Forge.stderr");
const TWO_PATHS = new Set(["renameSync", "rename", "copyFileSync", "copyFile"]);
// Phase 10.7: include both conversion paths and Promise-returning reads.
natives.push({ name: "new Blob", fn(...a) { return new Blob(...a); } });
natives.push({ name: "new File", fn(...a) { return new File(...a); } });
const webBlob = new Blob(["sample"]);
for (const method of ["slice", "text", "bytes", "arrayBuffer"]) {
  natives.push({ name: `Blob.${method}`, fn: Blob.prototype[method], self: webBlob });
}
const webForm = new FormData();
for (const method of ["append", "set", "get", "getAll", "has", "delete", "entries", "keys", "values"]) {
  natives.push({ name: `FormData.${method}`, fn: FormData.prototype[method], self: webForm });
}

const WITH_DATA = new Set(["writeFileSync", "writeFile", "appendFileSync", "appendFile"]);
const WITH_OPTIONS = new Set(["readdirSync", "readdir", "mkdirSync", "mkdir", "rmSync", "rm"]);
const WITH_ENCODING = new Set(["readFileSync", "readFile"]);

// Random argument counts alone never supply all five importKey arguments.
// Mix valid keys and short buffer views with malformed values to exercise
// both the WebIDL checks and the native cryptographic operations.
const hmacAlgorithm = { name: "HMAC", hash: "SHA-256" };
const hmacKey = await crypto.subtle.importKey("raw", new Uint8Array([1, 2, 3]),
  hmacAlgorithm, true, ["sign", "verify"]);
const hmacMessage = new Uint8Array([3, 4, 5]);
const hmacTag = await crypto.subtle.sign("HMAC", hmacKey, hmacMessage);

const aesKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 128 },
  false, ["encrypt", "decrypt"]);
const aesParams = { name: "AES-GCM", iv: new Uint8Array(12) };
const aesCiphertext = await crypto.subtle.encrypt(aesParams, aesKey, hmacMessage);
let aesCounter = 0;

function cryptoArguments(name) {
  const data = pick([hmacMessage, new Uint8Array(0), new DataView(hmacTag, 1, 3), anyValue(true)]);
  const hash = pick(["SHA-1", "SHA-256", "SHA-384", "SHA-512", "unknown"]);
  const algorithm = { name: "HMAC", hash };
  const usages = pick([["sign"], ["verify"], ["sign", "verify"], [], ["encrypt"]]);
  switch (name) {
    case "SubtleCrypto.encrypt": {
      const iv = new Uint8Array(12);
      new DataView(iv.buffer).setUint32(8, ++aesCounter);
      return [{ name: "AES-GCM", iv, tagLength: pick([96, 128, 100]) }, aesKey, data];
    }
    case "SubtleCrypto.decrypt":
      return [aesParams, aesKey, pick([aesCiphertext, data])];
    case "SubtleCrypto.digest":
      return [hash, data];
    case "SubtleCrypto.generateKey":
      return [algorithm, chance(0.5), usages];
    case "SubtleCrypto.importKey":
      return chance(0.5) ? ["raw", data, algorithm, chance(0.5), usages]
        : ["jwk", { kty: "oct", k: pick(["AQID", "AQ", "!", ""]) }, algorithm, false, usages];
    case "SubtleCrypto.exportKey":
      return [pick(["raw", "jwk", "spki"]), hmacKey];
    case "SubtleCrypto.sign":
      return ["HMAC", hmacKey, data];
    case "SubtleCrypto.verify":
      return ["HMAC", hmacKey, pick([hmacTag, new Uint8Array(32), data]), data];
  }
}

function argumentsFor(native) {
  const name = native.name;
  const count = Math.floor(random() * 5);

  if (name.startsWith("SubtleCrypto.") && chance(0.6)) {
    return cryptoArguments(name);
  }

  if (name.startsWith("fs.")) {
    const short = name.slice(3);
    const args = [pathValue()];

    if (TWO_PATHS.has(short)) {
      args.push(pathValue());
    } else if (WITH_DATA.has(short)) {
      args.push(anyValue(false));
    } else if (WITH_OPTIONS.has(short)) {
      args.push(pick(optionPool));
    } else if (WITH_ENCODING.has(short)) {
      args.push(chance(0.5) ? "utf8" : anyValue(false));
    }

    while (chance(0.15)) {
      args.push(anyValue(false));
    }

    return chance(0.05) ? args.slice(0, count % (args.length + 1)) : args;
  }

  if (name === "setTimeout" || name === "setInterval" || name === "queueMicrotask" ||
      name === "Forge.addSignalListener" || name === "Forge.removeSignalListener") {
    const args = name.includes("SignalListener")
      ? [chance(0.7) ? pick(["SIGINT", "SIGBREAK"]) : anyValue(true), callbackValue()]
      : [callbackValue()];

    for (let i = 0; i < count; i++) {
      args.push(chance(0.5) ? pick(numbers) : anyValue(true));
    }

    return args;
  }

  if (name === "EventTarget.dispatchEvent") {
    // Mostly real events, so listeners added by the fuzzer really run (the
    // callbacks it hands out never throw).
    return [chance(0.7) ? new Event(pick(["a", "b", "x"]), { cancelable: chance(0.5) }) : anyValue(true)];
  }

  if (name === "EventTarget.addEventListener" || name === "EventTarget.removeEventListener") {
    return [chance(0.7) ? pick(["a", "b", "x"]) : anyValue(true), callbackValue(),
            chance(0.5) ? pick([true, false, { once: true }, { capture: true }, { passive: true },
                                { signal: pick(webSignals) }, { signal: anyValue(true) }])
                        : anyValue(true)];
  }

  if (name === "structuredClone" || name === "MessagePort.postMessage") {
    const value = chance(0.5) ? anyValue(true) : { nested: [anyValue(true), new Map([[1, anyValue(true)]])] };
    const transfer = chance(0.6) ? undefined
      : pick([[new ArrayBuffer(4)], { transfer: [new ArrayBuffer(2)] }, [pick(webPorts)],
              { transfer: [new MessageChannel().port1] }, [anyValue(true)], anyValue(true)]);
    return transfer === undefined ? [value] : [value, transfer];
  }

  if (name === "new URLPattern" || name.startsWith("URLPattern.")) {
    const patternish = () => (chance(0.7)
      ? pick(["/a/:id", "https://h/*", { pathname: "/x/:y?" }, { hostname: "*.h", baseURL: "https://h" },
              "(\\d+", ":a/:a", "{", "/(a(?:b))", "https://[\\:\\:1]/", { ignoreCase: true }, "",
              { pathname: "/a/1" }, "https://h.example.com/a/1", "*", "\\"])
      : anyValue(true));
    const args = [patternish()];
    while (chance(0.4)) {
      args.push(patternish());
    }
    return args;
  }

  if (name === "new URL" || name === "URL.parse" || name === "URL.canParse" || name.startsWith("URL.") ||
      name.startsWith("URLSearchParams.") || name === "new URLSearchParams") {
    const urlish = () => (chance(0.7)
      ? pick(["https://h/", "//x", "?q=1", "#f", "file:///C|/a", "http://[::1]:80/", "a=b&c", "xn--zca",
              "https://\u00FC.example/", "\uD800", "http://1.2.3.4.5/", "sc:", "", " a b ", "%zz"])
      : anyValue(true));
    const args = [urlish()];
    while (chance(0.4)) {
      args.push(chance(0.3) ? callbackValue() : urlish());
    }
    return args;
  }

  if (name === "AbortSignal.any") {
    return [chance(0.7) ? webSignals.filter(() => chance(0.5)) : anyValue(true)];
  }

  if (name === "AbortSignal.timeout") {
    return [chance(0.5) ? pick([0, 1, 5, 2 ** 53, -1, NaN]) : anyValue(true)];
  }

  if (name === "TextDecoder.decode" || name === "new TextDecoder") {
    const first = name === "new TextDecoder"
      ? (chance(0.6) ? pick(["utf-8", "UTF-16BE", " latin1 ", "koi8-u", "x-user-defined", "gbk",
                             "replacement", "utf-7"]) : anyValue(true))
      : (chance(0.6) ? pick([new Uint8Array([0xE2, 0x82]), new Uint8Array([0xAC, 0x41]),
                             new Uint8Array([0xFF, 0xFE, 0x00, 0xD8]), new ArrayBuffer(3),
                             new DataView(new ArrayBuffer(5))]) : anyValue(false));
    const options = chance(0.5)
      ? pick([{ stream: true }, { stream: false }, { fatal: true }, { ignoreBOM: true }, {}])
      : anyValue(true);
    return count === 0 ? [] : count === 1 ? [first] : [first, options];
  }

  const args = [];
  for (let i = 0; i < count; i++) {
    args.push(anyValue(OUTPUT(name)));
  }
  return args;
}

// --------------------------------------------------------------- run ----

const timers = [];
const promises = [];
const calls = new Map();
let throws = 0;

function checkThrown(native, value, args) {
  if (value === SENTINEL) {
    if (!MAY_RUN_SCRIPT.has(native.name)) {
      violation(`${native.name}: script code threw through it`);
    }
    return;
  }

  // Phase 10.3: throwIfAborted() throws the signal's abort reason, which
  // is whatever value abort(reason) was given (the DOM Standard), so only
  // that exact value is allowed through.
  if (native.name === "AbortSignal.throwIfAborted" && native.self instanceof AbortSignal &&
      native.self.aborted && value === native.self.reason) {
    return;
  }

  if (!(value instanceof Error)) {
    violation(`${native.name}: threw a non-Error ${typeof value}: ${String(value).slice(0, 80)}`);
    return;
  }

  const own = Object.getOwnPropertyDescriptor(value, "code");
  if (own && !ERROR_CODES.has(own.value)) {
    violation(`${native.name}: unknown error code ${String(own.value)}`);
  }
}

function describe(args) {
  return args.map((a) => {
    try {
      if (typeof a === "string") return JSON.stringify(a.length > 40 ? a.slice(0, 40) + "..." : a);
      if (typeof a === "function") return "function";
      if (typeof a === "symbol" || typeof a === "bigint") return typeof a;
      return Object.prototype.toString.call(a);
    } catch {
      return "?";
    }
  }).join(", ");
}

out(`fuzz: seed ${seed}, ${totalCalls} calls over ${natives.length} natives`);

if (natives.length < 59) {
  violation(`only ${natives.length} natives were found; expected at least 59`);
}

// The natives that return a promise (and so must never throw).
function returnsPromise(name) {
  return (name.startsWith("fs.") && !name.endsWith("Sync")) ||
         name.startsWith("SubtleCrypto.") || name === "Blob.text" ||
         name === "Blob.bytes" || name === "Blob.arrayBuffer";
}

for (let i = 0; i < totalCalls; i++) {
  const native = pick(natives);
  const args = argumentsFor(native);
  const self = chance(0.1) ? anyValue(true) : native.self;
  let result;
  let threw = false;
  let thrown;

  calls.set(native.name, (calls.get(native.name) || 0) + 1);

  // Nothing between these two reads may touch an argument.
  const before = tripped;
  try {
    result = Reflect.apply(native.fn, self, args);
  } catch (e) {
    threw = true;
    thrown = e;
  }
  const ranScript = tripped !== before;

  if (ranScript && !MAY_RUN_SCRIPT.has(native.name)) {
    violation(`${native.name}: ran script code of an argument (${describe(args)})`);
  }

  if (threw) {
    throws++;
    checkThrown(native, thrown, args);
    if (returnsPromise(native.name)) {
      violation(`${native.name}: threw synchronously instead of rejecting (${describe(args)})`);
    }
  }

  if (native.name === "setTimeout" || native.name === "setInterval") {
    if (typeof result === "number") {
      timers.push(result);
    }
  } else if (returnsPromise(native.name)) {
    if (!(result instanceof Promise)) {
      violation(`${native.name}: did not return a Promise`);
    } else {
      const name = native.name;
      promises.push(result.then(
        () => {},
        (e) => checkThrown({ name }, e, args)));
    }
  }

  // Keep the scratch tree from disappearing for long.
  if (i % 200 === 0) {
    try { fs.mkdirSync("d0/sub", { recursive: true }); } catch {}
    try { fs.writeFileSync("f0", "seed"); } catch {}
  }
}

// Stop everything the run started, then wait for the fs work to finish.
for (const id of timers) {
  clearTimeout(id);
}

for (const fn of safeFunctions) {
  Forge.removeSignalListener("SIGINT", fn);
  Forge.removeSignalListener("SIGBREAK", fn);
}

for (let i = 0; i < 256; i++) {
  console.groupEnd();
}

Forge.exitCode = 0;

(async () => {
  await Promise.allSettled(promises);

  // Fuzzing must not have widened anything: the folder above the scratch
  // folder is still not readable.
  try {
    fs.readdirSync("..");
    violation("the folder above the scratch folder became readable");
  } catch (e) {
    if (e.code !== "PermissionDenied") {
      violation(`reading .. failed with ${e.code} instead of PermissionDenied`);
    }
  }

  const covered = natives.filter((n) => calls.has(n.name)).length;
  out(`fuzz: ${throws} throws, ${promises.length} promises, ${covered}/${natives.length} natives called`);

  if (covered < natives.length && totalCalls >= 2000) {
    const missed = natives.filter((n) => !calls.has(n.name)).map((n) => n.name);
    violation(`never called: ${missed.join(", ")}`);
  }

  for (const v of violations) {
    out("FUZZ VIOLATION " + v);
  }

  if (violations.length > 0) {
    Forge.exitCode = 1;
  }

  out("fuzz done");
})().catch((e) => {
  out("FUZZ VIOLATION the fuzzer itself failed: " + (e && e.message));
  Forge.exitCode = 1;
});
