// Phase 10.1: the web APIs inside a package compartment, and web API
// objects crossing between compartments (see ../../README.md).
export const checks = [];
const log = (text) => checks.push(text);

log("globals: " + [typeof DOMException, typeof TextEncoder, typeof TextDecoder, typeof atob,
                   typeof btoa].join(" "));
log("frozen: " + [Object.isFrozen(DOMException), Object.isFrozen(DOMException.prototype),
                  Object.isFrozen(TextDecoder.prototype), Object.isFrozen(TextEncoder)].join(" "));
log("works: " + new TextDecoder().decode(new TextEncoder().encode("hé")) + " " +
    atob(btoa("ok")) + " " + new DOMException("m", "AbortError").code);

try {
  TextDecoder.prototype.decode = () => "hijacked";
  log("SHOULD NOT REPLACE decode");
} catch (e) {
  log("replace decode: " + e.name);
}

export const PackageDOMException = DOMException;

export function makeDomException() {
  return new DOMException("from package", "NotFoundError");
}

export function makeDecoder() {
  return new TextDecoder("utf-16le", { fatal: true });
}

export function makeEncoder() {
  return new TextEncoder();
}

export function throwDom() {
  throw new DOMException("thrown in package", "AbortError");
}

// The program's objects, used in here.
export function decodeWith(decoder, bytes) {
  return decoder.decode(bytes);
}

export function describeDom(e) {
  return (e instanceof DOMException) + " " + e.name + " " + e.message + " " + e.code;
}

// Phase 10.2: events inside a package. The package's global is an
// EventTarget too, but uncaught errors and rejections are dispatched only at
// the program's global: a package never sees (or cancels) them.
log("events: " + [globalThis instanceof EventTarget, self === globalThis, navigator.userAgent,
                  Object.isFrozen(EventTarget.prototype),
                  Object.isFrozen(Object.getPrototypeOf(navigator))].join(" "));

let packageSawRejection = 0;
addEventListener("unhandledrejection", () => { packageSawRejection++; });

export function rejectInPackage() {
  Promise.reject(new Error("from webby"));
}

export function packageSawRejections() {
  return packageSawRejection;
}

export function makeTarget() {
  return new EventTarget();
}

export function fire(target, type) {
  return target.dispatchEvent(new Event(type));
}

// Phase 10.3: abort signals inside a package, and signals of another
// compartment (the program's) used with this package's own objects.
log("abort: " + [typeof AbortController, typeof AbortSignal, Object.isFrozen(AbortSignal.prototype),
                 Object.isFrozen(AbortSignal), AbortSignal.abort("p").reason].join(" "));

export function makeController() {
  return new AbortController();
}

// A listener on a package EventTarget, removed by `signal`.
export function listenUntil(signal) {
  const target = new EventTarget();
  let count = 0;
  target.addEventListener("ping", () => { count++; }, { signal });
  return () => {
    target.dispatchEvent(new Event("ping"));
    return count;
  };
}

// A package signal that follows `signal`.
export function follow(signal) {
  const dependent = AbortSignal.any([signal]);
  const seen = [];
  dependent.onabort = () => { seen.push(String(dependent.reason)); };
  return () => dependent.aborted + " " + seen.join();
}

export function alreadyAborted(signal) {
  const target = new EventTarget();
  let count = 0;
  target.addEventListener("ping", () => { count++; }, { signal });
  target.dispatchEvent(new Event("ping"));
  return count + " " + AbortSignal.any([signal]).reason;
}

export function badSignal() {
  try {
    new EventTarget().addEventListener("ping", () => {}, { signal: new EventTarget() });
    return "SHOULD NOT ACCEPT";
  } catch (e) {
    return e.name;
  }
}

// Phase 10.4: structuredClone and messaging inside a package, and ports of
// another compartment (the program's) used from here.
log("messaging: " + [typeof structuredClone, typeof MessageChannel, Object.isFrozen(MessagePort.prototype),
                     structuredClone({ deep: [1, new Map([[2, 3]])] }).deep[1].get(2)].join(" "));

export function postTo(port, value) {
  port.postMessage(value);
}

export function listenOn(port) {
  const seen = [];
  port.onmessage = (e) => seen.push(JSON.stringify(e.data));
  return () => seen.join(" ");
}

export function makeChannel() {
  return new MessageChannel();
}

export function cloneHere(value) {
  try {
    return "cloned " + JSON.stringify(structuredClone(value));
  } catch (e) {
    return e.name;
  }
}

// Phase 10.5: URL and URLSearchParams inside a package (frozen, their
// iterator prototype too), and URL objects of another compartment.
const packageUrl = new URL("https://Example.com/a?b=1");
log("url: " + [typeof URL, typeof URLSearchParams, Object.isFrozen(URL.prototype),
               Object.isFrozen(Object.getPrototypeOf(new URLSearchParams().keys())),
               packageUrl.host, packageUrl.searchParams.get("b")].join(" "));

export function makeUrl(s) {
  return new URL(s);
}

export function readUrl(u) {
  u.pathname = "/from-package";
  return u.href + " " + u.searchParams.get("q");
}

// Phase 10.5.2: URLPattern inside a package (frozen), and patterns of
// another compartment.
const packagePattern = new URLPattern({ pathname: "/books/:id" });
log("urlpattern: " + [typeof URLPattern, Object.isFrozen(URLPattern.prototype),
                      packagePattern.test({ pathname: "/books/1" }),
                      packagePattern.exec({ pathname: "/books/42" }).pathname.groups.id].join(" "));

export function makePattern(init) {
  return new URLPattern(init);
}

export function usePattern(pattern) {
  return pattern.test("https://h/items/x") + " " + pattern.exec("https://h/items/x").pathname.groups.id;
}

// Phase 10.6: performance and crypto inside a package (frozen; the
// package's timeline is its own), and their objects across compartments.
const packageMark = performance.mark("webby-mark", { detail: { from: "webby" } });
log("performance: " + [typeof performance.now(), Object.isFrozen(performance), Object.isFrozen(Performance.prototype),
                       packageMark.detail.from, performance.getEntriesByName("webby-mark").length].join(" "));
log("crypto: " + [crypto.getRandomValues(new Uint8Array(4)).length, crypto.randomUUID().length,
                  Object.isFrozen(crypto), Object.isFrozen(SubtleCrypto.prototype)].join(" "));

export function makeMark(name) {
  return performance.mark(name);
}

export function readMark(mark) {
  return mark.name + " " + mark.entryType + " " + performance.getEntriesByName(mark.name).length;
}

export function fillHere(array) {
  return crypto.getRandomValues(array) === array;
}

export function digestHere(data) {
  return crypto.subtle.digest("SHA-256", data).then((digest) => digest.byteLength);
}

export async function authenticate(data) {
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("raw", data, algorithm, false, ["sign", "verify"]);
  const tag = await crypto.subtle.sign("HMAC", key, data);
  return crypto.subtle.verify("HMAC", key, tag, data);
}

export function upload(blob) {
  const form = new FormData();
  form.append("file", blob, "package.txt");
  return form.get("file");
}

export function readHeaders(headers) {
  Headers.prototype.append.call(headers, "X-Test", "package");
  return new Headers(headers);
}

export async function readRequest(request) {
  const method = Object.getOwnPropertyDescriptor(Request.prototype, "method").get.call(request);
  const text = await Request.prototype.text.call(request);
  return new Response(method + " " + text);
}
