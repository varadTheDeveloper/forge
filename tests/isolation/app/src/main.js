// Phase 9.3: the entry module of the isolation runtime test. Run with no
// permissions; see ../../README.md for what each package tests.
import * as probe from "probe";
import data from "probe/data" with { type: "json" };
import { count, bump } from "live";
import * as webby from "webby";

const appSecret = "app-secret";  // a package must not see this binding
const lines = [];
const log = (text) => lines.push(text);

for (const line of probe.checks) {
  log("probe " + line);
}

log("meta in a package: " + probe.metaOk);
log("json across packages: " + data.name + " " + data.items.length);

// The program's own built-ins are untouched by the package.
log("app not polluted: " + (({}).polluted === undefined) + " " + !Object.isFrozen(Object.prototype));

// Ordinary values cross, as wrappers.
log("closure crosses: " + probe.callBack(() => "app-closure"));
log("data crosses: " + probe.identity([1, 2, 3]).length + " " + typeof appSecret);

// An intrinsic is replaced by the receiving side's own.
log("pollute through a wrapper: " + probe.pollute({}));
log("app not polluted after: " + (({}).polluted === undefined));
log("prototypes map: " + probe.protoIsOwn({}, [1]));
log("intrinsics map back: " + (probe.identity(Function) === Function) + " " +
  (probe.identity(Object.prototype) === Object.prototype));
log("Function through constructor: " + probe.reachFunction({}));

// Forge's own objects, functions and the global object never cross.
function refused(label, value) {
  try {
    probe.identity(value);
    log("SHOULD NOT CROSS " + label);
  } catch (e) {
    log("refused " + label + ": " + e.code);
  }
}

refused("fs", fs);
refused("fs function", fs.readFileSync);
refused("bound fs function", fs.readFileSync.bind(fs));
refused("console", console);
refused("console.log", console.log);
refused("Forge", Forge);
refused("Forge.env.get", Forge.env.get);
refused("global object", globalThis);
refused("import.meta.resolve", import.meta.resolve);
log("fs inside an object: " + probe.readProperty({ fs }, "fs"));
log("Forge.args crosses: " + Array.isArray(probe.identity(Forge.args)));

// Errors cross and keep their type.
try {
  probe.fail();
} catch (e) {
  log("error crosses: " + (e instanceof TypeError) + " " + e.message);
}

// RegExp statics are per compartment.
/token-(\d+)/.exec("token-123");
log("regexp statics separate: " + (probe.regexpLastMatch() !== "token-123") + " " +
  (RegExp.lastMatch === "token-123"));

// Snapshot semantics across compartments (a documented deviation).
log("live binding: bump=" + bump() + " seen=" + count);

// Logging a package's object prints the object, not "[Proxy]".
console.log(probe.sample);

// Phase 10.1: web API objects across compartments. The classes are
// intrinsics (one crossing becomes the other side's own); instances cross
// as wrappers, and a method called on another compartment's instance is
// forwarded to that compartment (runtime/WebApis.cpp, NativeForward).
for (const line of webby.checks) {
  log("webby " + line);
}

const packageError = webby.makeDomException();
log("web class maps: " + (webby.PackageDOMException === DOMException));
log("web exception from a package: " + (packageError instanceof DOMException) + " " +
  (packageError instanceof Error) + " " + packageError.name + " " + packageError.message + " " +
  packageError.code);
log("web getter forwarded: " +
  Object.getOwnPropertyDescriptor(DOMException.prototype, "code").get.call(packageError));
log("web exception toString: " + String(packageError));
console.log(packageError);

const packageDecoder = webby.makeDecoder();
log("web decoder from a package: " + packageDecoder.encoding + " " + packageDecoder.fatal + " " +
  packageDecoder.decode(new Uint8Array([0x41, 0, 0x42, 0])));
try {
  packageDecoder.decode(new Uint8Array([0x41]));
  log("SHOULD NOT DECODE");
} catch (e) {
  log("web forwarded error: " + (e instanceof TypeError));
}
const into = new Uint8Array(2);
log("web encodeInto forwarded: " + JSON.stringify(webby.makeEncoder().encodeInto("abc", into)) +
  " " + into.join(","));
log("web app decoder in a package: " +
  webby.decodeWith(new TextDecoder(), new Uint8Array([0x6f, 0x6b])));
log("web app exception in a package: " +
  webby.describeDom(new DOMException("app message", "SyntaxError")));
try {
  webby.throwDom();
} catch (e) {
  log("web thrown across: " + (e instanceof DOMException) + " " + e.name + " " + e.code);
}

// Phase 10.2: a listener of the program on a package's EventTarget, and a
// package's unhandled rejection, which only the program's global sees.
const packageTarget = webby.makeTarget();
const pings = [];
packageTarget.addEventListener("ping", (e) => pings.push(e.type));
log("web listener across compartments: " + pings.concat(webby.fire(packageTarget, "ping")).join(" "));
const seenRejections = [];
addEventListener("unhandledrejection", (e) => {
  seenRejections.push(e.reason.message);
  e.preventDefault();
});
webby.rejectInPackage();
await new Promise((resolve) => setTimeout(resolve, 20));
log("web package rejection reaches the program: " + seenRejections.join());
log("web package global saw: " + webby.packageSawRejections());

// Phase 10.3: abort signals across compartments. A signal of one
// compartment removes listeners of, and is followed by AbortSignal.any in,
// the other, both ways.
const appController = new AbortController();
const pingPackage = webby.listenUntil(appController.signal);
const pingsBefore = pingPackage();
const packageFollower = webby.follow(appController.signal);
appController.abort("app reason");
log("web app signal removes a package listener: " + pingsBefore + " " + pingPackage());
log("web package follows an app signal: " + packageFollower());
log("web aborted app signal in a package: " + webby.alreadyAborted(AbortSignal.abort("early")));
const packageController = webby.makeController();
const appDependent = AbortSignal.any([packageController.signal]);
let appSaw = "";
appDependent.onabort = () => { appSaw = String(appDependent.reason); };
const appTarget = new EventTarget();
let appPings = 0;
appTarget.addEventListener("ping", () => { appPings++; }, { signal: packageController.signal });
packageController.abort("package reason");
appTarget.dispatchEvent(new Event("ping"));
log("web app follows a package signal: " + appDependent.aborted + " " + appSaw + " " + appPings);
log("web package rejects a non-signal: " + webby.badSignal());

// Phase 10.4: messaging across compartments. A package posts to the
// program's port and listens on another; a port of one compartment cannot
// be transferred by another (a DataCloneError), and a package's
// structuredClone copies the program's data (through the wrapper, as a
// direct read would) but never its functions.
const appChannel = new MessageChannel();
const appReceived = [];
appChannel.port2.onmessage = (e) => appReceived.push(JSON.stringify(e.data));
webby.postTo(appChannel.port1, { from: "webby", list: [1, 2] });
const toPackage = new MessageChannel();
const packageSeen = webby.listenOn(toPackage.port2);
toPackage.port1.postMessage({ from: "app" });
await new Promise((resolve) => setTimeout(resolve, 20));
log("web package posts to an app port: " + appReceived.join(" "));
log("web app posts to a package listener: " + packageSeen());
const packageChannel = webby.makeChannel();
try {
  appChannel.port1.postMessage("x", [packageChannel.port1]);
  log("SHOULD NOT TRANSFER a package port");
} catch (e) {
  log("web transfer of a package port: " + e.name);
}
log("web package clones app data: " + webby.cloneHere({ a: [1, { b: 2 }] }) + " | " +
  webby.cloneHere({ f() {} }));

// Phase 10.5: URL objects across compartments. Getters, setters and
// methods called on another compartment's URL or URLSearchParams are
// forwarded to that compartment.
const packageUrl = webby.makeUrl("https://h.example/p?q=1");
packageUrl.searchParams.append("r", "2");
packageUrl.hash = "h";
log("web package URL in the app: " + packageUrl.href + " " + packageUrl.searchParams.get("r") + " " +
  String(packageUrl));
const appUrl = new URL("https://app.example/?q=app");
log("web app URL in a package: " + webby.readUrl(appUrl) + " " + appUrl.pathname);

// Phase 10.5.2: URLPattern objects across compartments (methods and
// getters forwarded to the pattern's own compartment).
const packagePattern = webby.makePattern({ pathname: "/items/:id" });
log("web package URLPattern in the app: " + packagePattern.test({ pathname: "/items/7" }) + " " +
  packagePattern.exec({ pathname: "/items/7" }).pathname.groups.id + " " + packagePattern.hasRegExpGroups);
log("web app URLPattern in a package: " + webby.usePattern(new URLPattern({ pathname: "/items/:id" })));

// Phase 10.6: performance entries and crypto across compartments. Each
// realm has its own timeline; getters run in the entry's own compartment.
const packageMark = webby.makeMark("from-webby");
log("web package mark in the app: " + packageMark.name + " " + packageMark.entryType + " " +
  performance.getEntriesByName("from-webby").length);
log("web app mark in a package: " + webby.readMark(performance.mark("from-app")));
log("web package fills an app array: " + webby.fillHere(new Uint32Array(4)));
log("web package digests app bytes: " + await webby.digestHere(new Uint8Array([1, 2, 3])));

log("web package HMAC: " + await webby.authenticate(new Uint8Array([1, 2, 3])));

const appHeaders = new Headers({ "X-Test": "app" });
const packageHeaders = webby.readHeaders(appHeaders);
log("package headers: " + Headers.prototype.get.call(packageHeaders, "x-test") +
    " / " + appHeaders.get("X-Test"));

const localRequest = new Request("https://example.test/", { method: "POST", body: "local" });
const localResponse = await webby.readRequest(localRequest);
log("package body: " + await Response.prototype.text.call(localResponse));

const packageUpload = webby.upload(new Blob(["contents"], { type: "text/plain" }));
log("package upload: " + packageUpload.name + " " + packageUpload.type + " " +
    await new Blob([packageUpload]).text());

// Timers and microtasks belong to the realm that made them.
let appTimerRan = false;
const appTimer = setTimeout(() => { appTimerRan = true; }, 20);
log("clear from a package: " + probe.clear(appTimer));
log("package timer: " + await probe.later("later-ok"));
log("package microtask: " + await probe.micro(() => "micro-ok"));
await new Promise((resolve) => probe.crossMicro(() => { log("wrapped microtask ran"); resolve(); }));
await new Promise((resolve) => setTimeout(resolve, 60));
log("app timer survived: " + appTimerRan);

// Dynamic imports: inside a package, of a throwing package, of a cycle.
log("package dynamic import: " + await probe.loadHelper());
log("spread import: " + await probe.spreadImport());

try {
  await import("thrower");
  log("SHOULD NOT LOAD thrower");
} catch (e) {
  log("thrower: " + (e instanceof TypeError) + " " + e.message);
}

try {
  await import("cycle-a");
  log("SHOULD NOT LOAD cycle");
} catch (e) {
  log("cycle: " + e.code + " " + e.message.includes("cycle-a -> cycle-b -> cycle-a"));
}

console.log(lines.join("\n"));
console.log("isolation done");
