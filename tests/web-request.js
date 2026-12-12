(async () => {
  let checks = 0;
  let failed = 0;
  let timer;

  function check(value, label) {
    ++checks;
    if (!value) {
      ++failed;
      console.log("REQUEST FAIL: " + label);
    }
  }

  function equal(actual, expected, label) {
    check(Object.is(actual, expected), label + " (got " + String(actual) + ")");
  }

  function throws(fn, label) {
    try {
      fn();
      check(false, label);
    } catch (error) {
      check(error instanceof TypeError, label);
    }
  }

  async function rejects(fn, label) {
    try {
      await fn();
      check(false, label);
    } catch (error) {
      check(error instanceof TypeError, label);
    }
  }

  async function run() {
    const url = "https://example.com/path?q=1";
    const request = new Request(url);
    equal(request.url, url, "absolute URL");
    equal(request.method, "GET", "default method");
    equal(request.mode, "cors", "default mode");
    equal(request.credentials, "same-origin", "default credentials");
    equal(request.cache, "default", "default cache");
    equal(request.redirect, "follow", "default redirect");
    equal(request.referrer, "about:client", "default referrer");
    equal(request.referrerPolicy, "", "default referrer policy");
    equal(request.integrity, "", "default integrity");
    equal(request.keepalive, false, "default keepalive");
    equal(request.destination, "", "default destination");
    equal(request.body, null, "default body");
    equal(request.bodyUsed, false, "default bodyUsed");
    check(request.headers instanceof Headers, "default headers");
    check(request.signal instanceof AbortSignal, "default signal");
    equal(request.signal.aborted, false, "default signal active");
    equal(await request.text(), "", "empty body text");
    equal(request.bodyUsed, false, "null body remains unused");
    equal(new Request("HTTPS://EXAMPLE.COM:443/a/../b").url, "https://example.com/b", "URL normalization");
    equal(new Request(new URL(url)).url, url, "URL object");
    throws(() => new Request("/relative"), "relative URL");
    throws(() => new Request("https://user:pass@example.com/"), "URL credentials");
    throws(() => new Request("https://user@example.com/"), "URL username");

    for (const method of ["delete", "get", "head", "options", "post", "put"]) {
      equal(new Request(url, { method }).method, method.toUpperCase(), "normalize " + method);
    }
    equal(new Request(url, { method: "pAtCh" }).method, "pAtCh", "extension method case");
    for (const method of ["CONNECT", "trace", "TrAcK", "", "BAD METHOD", "GET\n", "A:B"]) {
      throws(() => new Request(url, { method }), "reject method " + JSON.stringify(method));
    }
    for (const method of ["GET", "HEAD"]) {
      throws(() => new Request(url, { method, body: "" }), method + " rejects empty string body");
    }

    const headers = new Headers([["X-Test", " one "], ["x-test", "two"]]);
    const custom = new Request(url, { headers, method: "POST", body: "hello" });
    equal(custom.headers.get("X-TEST"), "one, two", "combined headers");
    headers.set("x-test", "changed");
    equal(custom.headers.get("x-test"), "one, two", "headers copied");
    custom.headers.set("X-Extra", "value");
    equal(custom.headers.get("x-extra"), "value", "mutable request headers");
    equal(custom.headers.get("content-type"), "text/plain;charset=UTF-8", "string content type");
    const copy = custom.clone();
    check(copy.headers !== custom.headers, "clone independent headers");
    copy.headers.delete("x-test");
    check(custom.headers.has("x-test"), "clone header isolation");
    equal(custom.bodyUsed, false, "clone leaves original unused");
    equal(await custom.text(), "hello", "original body");
    equal(custom.bodyUsed, true, "consumed original");
    equal(copy.bodyUsed, false, "clone still unused");
    equal(await copy.text(), "hello", "clone body");
    await rejects(() => custom.text(), "second body read");
    throws(() => custom.clone(), "clone consumed request");
    throws(() => new Request(custom), "construct from consumed request");

    const post = body => new Request(url, { method: "POST", body });
    const form = post(new URLSearchParams([["a", "x y"], ["a", "&"]]));
    equal(form.headers.get("content-type"), "application/x-www-form-urlencoded;charset=UTF-8", "form type");
    equal(await form.text(), "a=x+y&a=%26", "form encoding");
    const blob = post(new Blob(["abc"], { type: "text/custom" }));
    equal(blob.headers.get("content-type"), "text/custom", "Blob type");
    equal(await blob.text(), "abc", "Blob body");
    const bytes = new Uint8Array([9, 0, 127, 255, 8]);
    const binary = post(bytes.subarray(1, 4));
    bytes.fill(0);
    equal(binary.headers.get("content-type"), null, "binary has no inferred type");
    equal(new Uint8Array(await binary.arrayBuffer()).join(","), "0,127,255", "typed array snapshot");
    const explicit = new Request(url, { method: "POST", headers: { "Content-Type": "text/custom" }, body: "x" });
    equal(explicit.headers.get("content-type"), "text/custom", "explicit content type");

    const source = post("transfer");
    const derived = new Request(source);
    equal(derived.url, url, "inherited URL");
    equal(derived.method, "POST", "inherited method");
    equal(source.bodyUsed, true, "constructor transfers body");
    equal(await derived.text(), "transfer", "transferred body");
    const override = new Request(request, { method: "PUT", body: "new" });
    equal(override.method, "PUT", "constructor method override");
    equal(await override.text(), "new", "constructor body override");

    const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array([65])); c.close(); } });
    throws(() => post(stream), "stream requires duplex");
    const streamed = new Request(url, { method: "POST", body: stream, duplex: "half" });
    equal(streamed.duplex, "half", "stream duplex");
    equal(await streamed.text(), "A", "stream body");
    let reason;
    const pending = new ReadableStream({ cancel(value) { reason = value; } });
    const cancellable = new Request(url, { method: "POST", body: pending, duplex: "half" });
    await cancellable.body.cancel("stop");
    equal(reason, "stop", "stream cancellation reason");
    equal(cancellable.bodyUsed, true, "cancelled body used");
    throws(() => cancellable.clone(), "clone cancelled body");

    const controller = new AbortController();
    const linked = new Request(url, { signal: controller.signal });
    const signals = [linked.signal, linked.clone().signal, new Request(linked).signal];
    check(new Set([controller.signal, ...signals]).size === 4, "distinct dependent signals");
    controller.abort("stop");
    for (const signal of signals) {
      check(signal.aborted && signal.reason === "stop", "dependent signal abort reason");
    }
    equal(new Request(url, { signal: controller.signal }).signal.reason, "stop", "already aborted signal");
    for (const key of ["mode", "credentials", "cache", "redirect", "referrerPolicy", "duplex"]) {
      throws(() => new Request(url, { [key]: "invalid" }), "invalid " + key);
    }
    throws(() => new Request(url, { mode: "navigate" }), "navigate mode");
    throws(() => new Request(url, { cache: "only-if-cached" }), "only-if-cached requires same-origin");
  }

  try {
    await Promise.race([run(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), 10000);
    })]);
  } catch (error) {
    ++failed;
    console.log("REQUEST FAIL: " + String(error));
  } finally {
    clearTimeout(timer);
  }
  console.log("request done: " + checks + " checks, " + failed + " failed");
  if (failed && typeof process !== "undefined") process.exitCode = 1;
})();
