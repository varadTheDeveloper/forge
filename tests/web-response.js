(async function () {
  "use strict";
  let checks = 0, failed = 0, finished = false;
  const readers = new Set();
  const log = typeof print === "function" ? print : (...args) => console.log(...args);
  function check(ok, label) {
    ++checks;
    if (!ok) {
      ++failed;
      log("RESPONSE FAIL: " + label);
    }
  }
  function eq(actual, expected, label) {
    check(Object.is(actual, expected), label + " expected " + String(expected) + ", got " + String(actual));
  }
  function throws(fn, type, label) {
    try { fn(); check(false, label + " did not throw"); }
    catch (e) { check(e instanceof type, label + " threw " + String(e)); }
  }
  async function rejects(fn, type, label) {
    let promise;
    try { promise = fn(); }
    catch (e) { check(false, label + " threw synchronously: " + String(e)); return; }
    check(promise != null && typeof promise.then === "function", label + " returns a promise");
    try { await promise; check(false, label + " resolved"); }
    catch (e) { check(e instanceof type, label + " rejected with " + String(e)); }
  }
  function reader(body, options) {
    const r = body.getReader(options);
    readers.add(r);
    return r;
  }
  function release(r) { r.releaseLock(); readers.delete(r); }
  function finish() {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    for (const r of readers) {
      try { r.cancel().catch(() => {}); } catch (_) {}
      try { r.releaseLock(); } catch (_) {}
    }
    readers.clear();
    log("response done: " + checks + " checks, " + failed + " failed");
    if (failed && typeof process !== "undefined") process.exitCode = 1;
  }
  const timer = setTimeout(() => { check(false, "timeout"); finish(); }, 15000);
  try {
    const empty = new Response();
    eq(empty.status, 200, "default status");
    eq(empty.statusText, "", "default statusText");
    eq(empty.ok, true, "default ok");
    eq(empty.type, "default", "default type");
    eq(empty.url, "", "default URL");
    eq(empty.redirected, false, "default redirected");
    eq(empty.body, null, "default body");
    eq(await empty.text(), "", "null body text");
    eq(empty.bodyUsed, false, "null body remains unused");
    for (const status of [0, 101, 199, 600, 999])
      throws(() => new Response(null, { status }), RangeError, "invalid status " + status);
    for (const statusText of ["bad\rtext", "bad\ntext", "\0", "\x7f", "\u0100"])
      throws(() => new Response(null, { statusText }), TypeError, "invalid statusText " + JSON.stringify(statusText));
    for (const status of [204, 205, 304]) {
      const r = new Response(null, { status });
      eq(r.body, null, status + " null body");
      eq(r.ok, status < 300, status + " ok");
      eq(r.clone().status, status, status + " clone");
      throws(() => new Response("", { status }), TypeError, status + " empty string body");
      throws(() => new Response(new Uint8Array(0), { status }), TypeError, status + " empty bytes");
    }
    const headers = new Headers([["X-Test", " one "], ["x-test", "two"]]);
    const original = new Response("hello", { status: 201, statusText: "Created", headers });
    headers.set("x-test", "outside");
    eq(original.headers.get("X-Test"), "one, two", "copied and combined headers");
    eq(original.headers.get("content-type"), "text/plain;charset=UTF-8", "string content type");
    const copy = original.clone();
    eq(copy.status, 201, "clone status");
    eq(copy.statusText, "Created", "clone statusText");
    check(copy.headers !== original.headers && copy.body !== original.body, "independent clone objects");
    copy.headers.set("x-test", "copy");
    eq(original.headers.get("x-test"), "one, two", "clone header isolation");
    original.headers.delete("x-test");
    eq(copy.headers.get("x-test"), "copy", "original header isolation");
    eq(await copy.text(), "hello", "clone text");
    eq(original.bodyUsed, false, "clone consumption independent");
    eq(await original.text(), "hello", "original text");
    eq(original.bodyUsed, true, "consumed body");
    throws(() => original.clone(), TypeError, "clone consumed response");
    await rejects(() => original.text(), TypeError, "second read");
    const raw = new Uint8Array([9, 65, 66, 67, 8]);
    const buffer = new Response(raw.buffer);
    const view = new Response(raw.subarray(1, 4));
    const data = new Response(new DataView(raw.buffer, 2, 2));
    raw.fill(0);
    eq(Array.from(new Uint8Array(await buffer.arrayBuffer())).join(), "9,65,66,67,8", "ArrayBuffer snapshot");
    eq(await view.text(), "ABC", "typed array range snapshot");
    eq(await data.text(), "BC", "DataView range snapshot");
    const bom = new Uint8Array([239, 187, 191, 195, 169]);
    const binary = new Response(bom);
    eq(binary.headers.get("content-type"), null, "binary content type absent");
    const bytes = await binary.bytes();
    check(bytes instanceof Uint8Array, "bytes result type");
    eq(Array.from(bytes).join(), "239,187,191,195,169", "bytes preserve BOM");
    eq(await new Response(bom).text(), "\u00e9", "text strips UTF-8 BOM");
    eq((await new Response('\uFEFF{"n":7}').json()).n, 7, "JSON strips BOM");
    await rejects(() => new Response("{").json(), SyntaxError, "malformed JSON");
    await rejects(() => new Response().json(), SyntaxError, "empty JSON");
    const json = Response.json({ n: [1, true] }, { status: 202 });
    eq(json.status, 202, "static JSON status");
    eq(json.headers.get("content-type"), "application/json", "static JSON content type");
    eq(await json.text(), '{"n":[1,true]}', "static JSON serialization");
    eq(Response.json(null, { headers: { "Content-Type": "custom/json" } }).headers.get("content-type"), "custom/json", "JSON header override");
    throws(() => Response.json(undefined), TypeError, "undefined JSON");
    throws(() => Response.json({}, { status: 204 }), TypeError, "JSON null-body status");
    const url = "https://example.test/a%20b?q=1#part";
    eq(Response.redirect(url).status, 302, "default redirect status");
    for (const status of [301, 302, 303, 307, 308]) {
      const r = Response.redirect(url, status);
      eq(r.status, status, "redirect status " + status);
      eq(r.headers.get("location"), url, "redirect location " + status);
      eq(r.body, null, "redirect null body " + status);
      throws(() => r.headers.delete("location"), TypeError, "immutable redirect " + status);
    }
    throws(() => Response.redirect(url, 200), RangeError, "invalid redirect status");
    throws(() => Response.redirect("http://["), TypeError, "invalid redirect URL");
    const error = Response.error();
    eq(error.type, "error", "error type");
    eq(error.status, 0, "error status");
    eq(error.ok, false, "error ok");
    eq(error.body, null, "error body");
    throws(() => error.headers.set("x", "1"), TypeError, "immutable error headers");
    throws(() => error.clone().headers.append("x", "1"), TypeError, "immutable cloned error headers");
    const blobResponse = new Response(new Blob(["abc"], { type: "text/custom" }));
    eq(blobResponse.headers.get("content-type"), "text/custom", "Blob content type");
    const blob = await blobResponse.blob();
    eq(blob.type, "text/custom", "returned Blob type");
    eq(await blob.text(), "abc", "returned Blob contents");
    const params = new URLSearchParams("a=one+two&a=%2B&empty=");
    const form = new Response(params);
    params.set("a", "changed");
    eq(form.headers.get("content-type"), "application/x-www-form-urlencoded;charset=UTF-8", "params content type");
    eq(await form.clone().text(), "a=one+two&a=%2B&empty=", "params snapshot");
    const fields = await form.formData();
    eq(fields.getAll("a").join("|"), "one two|+", "urlencoded repeated fields");
    eq(fields.get("empty"), "", "urlencoded empty field");
    await rejects(() => new Response("a=b").formData(), TypeError, "unsupported form content type");
    const stream = new Response("abc"), locked = reader(stream.body);
    check(stream.body.locked && !stream.bodyUsed, "locking alone does not disturb body");
    throws(() => stream.clone(), TypeError, "clone locked body");
    await rejects(() => stream.text(), TypeError, "read locked body");
    release(locked);
    check(!stream.body.locked && !stream.bodyUsed, "release unread body");
    const active = reader(stream.body);
    eq((await active.read()).value[0], 97, "stream first byte");
    release(active);
    check(stream.bodyUsed && !stream.body.locked, "read then release remains disturbed");
    await rejects(() => stream.arrayBuffer(), TypeError, "read disturbed body");
    const consumed = new Response("ok");
    await consumed.text();
    check(consumed.bodyUsed && consumed.body.locked, "consumed body remains locked");
    const invalid = new Response(new ReadableStream({
      start(controller) { controller.enqueue("not bytes"); controller.close(); }
    }));
    await rejects(() => invalid.text(), TypeError, "reject non-byte chunks");
    check(invalid.bodyUsed && invalid.body.locked, "invalid body remains locked");
    const canceled = new Response("cancel");
    await canceled.body.cancel();
    eq(canceled.bodyUsed, true, "cancel disturbs body");
    throws(() => canceled.clone(), TypeError, "clone canceled body");
    await rejects(() => canceled.bytes(), TypeError, "read canceled body");
    const byob = reader(new Response("abcd").body, { mode: "byob" });
    eq(Array.from((await byob.read(new Uint8Array(2))).value).join(), "97,98", "BYOB first read");
    eq(Array.from((await byob.read(new Uint8Array(4))).value).join(), "99,100", "BYOB remainder");
    eq((await byob.read(new Uint8Array(1))).done, true, "BYOB EOF");
    release(byob);
    const tee = new Response(new ReadableStream({ start(c) { c.enqueue(Uint8Array.of(65)); c.enqueue(Uint8Array.of(66)); c.close(); } }));
    const branch = tee.clone();
    eq((await Promise.all([tee.text(), branch.text()])).join("|"), "AB|AB", "clone tees stream");
    const broken = new Response(new ReadableStream({ start(c) { c.error(new Error("source")); } }));
    const other = broken.clone();
    await Promise.all([rejects(() => broken.text(), Error, "source error"), rejects(() => other.text(), Error, "tee error")]);
  } catch (e) { check(false, "unexpected exception: " + (e.stack || e)); }
  finally { finish(); }
})();
