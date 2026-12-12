// Compile-only checks for ../forge.d.ts (never run). CI runs
// `tsc -p types/test`; a line marked @ts-expect-error must stay an error.

const t: string = fs.readFileSync("a.txt", "utf8");
const b: Uint8Array = fs.readFileSync("a.txt");
const e: ForgeDirEntry[] = fs.readdirSync(".", { withFileTypes: true });
const n: string[] = fs.readdirSync(".");
async function f() { const s = await fs.stat("x"); return s.isFile && s.nlink; }
const id = setTimeout((a: number, s: string) => console.log(a, s), 10, 1, "x");
clearTimeout(id);
Forge.exitCode = 3;
const v: string | undefined = Forge.env.get("PATH");
Forge.addSignalListener("SIGINT", (s) => { Forge.stdout.write(s); });
try { fs.rmSync("d", { recursive: true }); } catch (err) { const fe = err as ForgeError; if (fe.code === "PermissionDenied") print(fe.permission); }
try { fs.readFileSync("x"); } catch (err) { const fe = err as ForgeError; const who: string | undefined = fe.package; print(who ?? "the program"); }
queueMicrotask(() => {});
// @ts-expect-error  Forge is frozen
Forge.version = "x";
// @ts-expect-error  wrong signal
Forge.addSignalListener("SIGTERM", () => {});
// @ts-expect-error  paths must be strings
fs.readFileSync(new Uint8Array(1));
function never(): number { Forge.exit(1); }

// Phase 10.2: events.
const target = new EventTarget();
target.addEventListener("x", (ev: Event) => ev.preventDefault(), { once: true, passive: false });
target.addEventListener("x", { handleEvent(ev: Event) { ev.stopPropagation(); } }, true);
const delivered: boolean = target.dispatchEvent(new CustomEvent<number>("x", { detail: 1 }));
const detail: number = new CustomEvent<number>("x", { detail: 2 }).detail;
addEventListener("error", (ev) => { const m: string = ev.message; ev.preventDefault(); void m; });
addEventListener("unhandledrejection", (ev) => { const r: unknown = ev.reason; void r; });
addEventListener("custom", (ev: Event) => { void ev.timeStamp; });
onerror = (message, source, lineno, colno, error) => true;
onunhandledrejection = (ev) => { void ev.promise; return false; };
reportError(new Error("x"));
const ua: string = navigator.userAgent;
const me: typeof globalThis = self;
const phase: number = Event.AT_TARGET;
void delivered; void detail; void ua; void me; void phase;
// @ts-expect-error  dispatchEvent needs an Event
target.dispatchEvent({ type: "x" });

// Phase 10.3: AbortController and AbortSignal.
const controller = new AbortController();
target.addEventListener("x", () => {}, { signal: controller.signal });
const combined: AbortSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(1000)]);
combined.onabort = (ev: Event) => { const why: unknown = combined.reason; void why; void ev; };
combined.addEventListener("abort", (ev) => { void ev.isTrusted; });
controller.abort(new Error("stop"));
const wasAborted: boolean = AbortSignal.abort().aborted;
void wasAborted;
controller.signal.throwIfAborted();
// @ts-expect-error  AbortSignal has no constructor
new AbortSignal();
// Phase 10.4: structuredClone and messaging.
const copy: { n: number } = structuredClone({ n: 1 });
const moved = new ArrayBuffer(8);
structuredClone(moved, { transfer: [moved] });
const channel = new MessageChannel();
channel.port2.onmessage = (ev: MessageEvent) => { const d: unknown = ev.data; void d; void ev.ports[0]; };
channel.port2.addEventListener("message", (ev) => { void ev.data; });
channel.port1.postMessage({ copy }, [moved]);
channel.port1.postMessage("x", { transfer: [] });
channel.port1.start();
channel.port1.close();
const made: MessageEvent<string> = new MessageEvent("message", { data: "d", ports: [channel.port1] });
void made.source;
// @ts-expect-error  MessagePort has no constructor
new MessagePort();
// Phase 10.5: URL and URLSearchParams.
const u = new URL("../x?a=1", "https://example.com/dir/");
const maybe: URL | null = URL.parse("nope");
const ok: boolean = URL.canParse("https://h/");
u.searchParams.append("b", "2");
for (const [k, v] of u.searchParams) { void k.length; void v.length; }
const sp = new URLSearchParams({ a: "1" });
const fromPairs = new URLSearchParams([["a", "1"], ["b", "2"]]);
const first: string | null = sp.get("a");
void maybe; void ok; void first; void fromPairs.size; void u.origin;
// @ts-expect-error  origin is read-only
u.origin = "x";
// Phase 10.5.2: URLPattern.
const pat = new URLPattern("/books/:id", "https://example.com", { ignoreCase: true });
const hit: URLPatternResult | null = pat.exec("https://example.com/books/1");
const bookId: string | undefined = hit?.pathname.groups.id;
const matches: boolean = new URLPattern({ pathname: "/x/*" }).test({ pathname: "/x/y" });
void bookId; void matches; void pat.hasRegExpGroups;
// @ts-expect-error  the components are read-only
pat.pathname = "/";
// Phase 10.6: performance and crypto.
const started: number = performance.now() + performance.timeOrigin;
const markEntry: PerformanceMark = performance.mark("m", { detail: { a: 1 }, startTime: 1 });
const measureEntry: PerformanceMeasure = performance.measure("x", { start: "m", duration: 2 });
new PerformanceObserver((list, observer) => { void list.getEntries().length; observer.disconnect(); })
  .observe({ type: "mark", buffered: true });
const filled: Uint32Array = crypto.getRandomValues(new Uint32Array(4));
const uuid: string = crypto.randomUUID();
// @ts-expect-error  keys must be imported or generated
new CryptoKey();
async function authenticate(bytes: Uint8Array): Promise<boolean> {
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const key: CryptoKey = await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", key);
  const verifier = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["verify"] as const);
  const copy: ArrayBuffer = await crypto.subtle.exportKey("raw", key);
  const tag = await crypto.subtle.sign("HMAC", key, bytes);
  return crypto.subtle.verify("HMAC", verifier, tag, bytes);
}

const digestPromise: Promise<ArrayBuffer> = crypto.subtle.digest("SHA-256", new Uint8Array([1]));
const quotaError = new QuotaExceededError("full", { quota: 1, requested: 2 });
void started; void markEntry.detail; void measureEntry.duration; void filled; void uuid; void digestPromise;
void (quotaError.quota === null);
// @ts-expect-error  floating-point arrays are refused
crypto.getRandomValues(new Float64Array(1));
// @ts-expect-error  crypto is read-only
crypto = crypto;

// @ts-expect-error  the signal option takes an AbortSignal
target.addEventListener("x", () => {}, { signal: controller });
// @ts-expect-error  PromiseRejectionEvent needs its dictionary
new PromiseRejectionEvent("x");

const upload = new File([new Blob(["hi"]), new Uint8Array(2)], "data.bin", { lastModified: 0 });
const parts = new FormData();
parts.append("file", upload);
parts.set("file", upload.slice(1), "short.bin");
const uploaded: FormDataEntryValue | null = parts.get("file");
const uploadBytes: Promise<Uint8Array> = upload.bytes();
// @ts-expect-error  only Blob and File values accept filename overrides
parts.append("field", "text", "file.txt");

async function readUpload(file: File): Promise<number> {
  let count = 0;
  for await (const chunk of file.stream()) count += chunk.byteLength;
  return count;
}

const byteSink = new WritableStream<Uint8Array>({
  write(chunk, controller) {
    if (chunk.byteLength === 0) controller.error(new Error("empty chunk"));
  }
}, new ByteLengthQueuingStrategy({ highWaterMark: 4096 }));
const byteWriter = byteSink.getWriter();
const nextWrite: Promise<void> = byteWriter.write(new Uint8Array(1));
// @ts-expect-error  the writer accepts only bytes
byteWriter.write("hello");

const decodedUpload: ReadableStream<string> = upload.stream().pipeThrough(new TextDecoderStream());
const encodeAgain: Promise<void> = decodedUpload.pipeThrough(new TextEncoderStream()).pipeTo(byteSink);

const [firstCopy, secondCopy] = ReadableStream.from([1, 2, 3]).tee();
const firstNumber: Promise<ReadableStreamReadResult<number>> = firstCopy.getReader().read();

const byteSource = new ReadableStream({
  type: "bytes",
  pull(controller) {
    controller.enqueue(new Uint8Array([1, 2]));
    controller.close();
  }
});
const into = byteSource.getReader({ mode: "byob" });
const filledView: Promise<ReadableStreamBYOBReadResult<Uint16Array>> =
  into.read(new Uint16Array(4), { min: 1 });

const restored: ReadableStream<Uint8Array> = upload.stream()
  .pipeThrough(new CompressionStream("gzip"))
  .pipeThrough(new DecompressionStream("gzip"));

const responseHeaders = new Headers({ "X-Test": "one" });
const copiedHeaders = new Headers(responseHeaders);
copiedHeaders.append("Set-Cookie", "a=1");
const cookiesFromHeaders: string[] = copiedHeaders.getSetCookie();
const headerPairs: [string, string][] = [...copiedHeaders];
const headerValue: string | null = copiedHeaders.get("x-test");
// @ts-expect-error Headers require a value to append
copiedHeaders.append("x-test");

const localResponse = Response.json({ ok: true }, { status: 201, headers: copiedHeaders });
const localBody: ReadableStream<Uint8Array> | null = localResponse.body;
const localBytes: Promise<Uint8Array> = localResponse.clone().bytes();
const localText: Promise<string> = new Response(new URLSearchParams("a=b")).text();
// @ts-expect-error an arbitrary object requires Response.json()
new Response({ data: 1 });

const localRequest = new Request("https://example.test", {
  method: "POST", headers: copiedHeaders, body: new Uint8Array(3), duplex: "half",
});
const requestAbort: AbortSignal = localRequest.clone().signal;
const requestText: Promise<string> = new Request(localRequest).text();
// @ts-expect-error streaming request bodies support half duplex only
new Request(localRequest, { duplex: "full" });

const multipartFields = new FormData();
multipartFields.append("name", "Forge");
const multipartBody = new Response(multipartFields);
const uploadRequest = new Request("https://example.test", { method: "POST", body: multipartFields });
