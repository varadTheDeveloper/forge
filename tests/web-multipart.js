(async () => {
  "use strict";
  let checks = 0, failed = 0, timer;
  const log = typeof print === "function" ? print : (...args) => console.log(...args);
  const encoder = new TextEncoder();
  const utf8 = value => encoder.encode(value);
  function check(ok, label) {
    ++checks;
    if (!ok) {
      ++failed;
      log("MULTIPART FAIL " + label);
    }
  }
  function equalBytes(actual, expected, label) {
    const n = Math.min(actual.length, expected.length);
    let i = 0;
    while (i < n && actual[i] === expected[i]) ++i;
    check(i === n && actual.length === expected.length,
      `${label} at byte ${i}: got ${actual[i]}, expected ${expected[i]} ` +
      `(lengths ${actual.length}/${expected.length})`);
  }
  function boundaryOf(body, label) {
    const header = body.headers.get("content-type") || "";
    const match = /^multipart\/form-data;\s*boundary=(?:"([^"]+)"|([^\s;]+))$/i.exec(header);
    const boundary = match && (match[1] || match[2]);
    check(!!boundary && /^[0-9A-Za-z'()+_,./:=?-]{1,70}$/.test(boundary),
      `${label} invalid content-type ${JSON.stringify(header)}`);
    return boundary;
  }
  const crlf = "\r\n";
  function field(boundary, name, value) {
    return `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  }
  function fileHeader(boundary, name, filename, type) {
    return `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; ` +
      `filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`;
  }
  const source = new Uint8Array(131072 + 513);
  for (let i = 0; i < source.length; ++i) source[i] = (i * 31 + 7) & 255;
  const binary = new Blob([source]).slice(17, -29, "application/x-forge");
  const payload = source.subarray(17, source.length - 29);
  const url = "https://example.invalid/multipart";
  async function run(label, make) {
    const form = new FormData();
    form.append("item", "first");
    form.append('a"b\nc\rd\r\ne', "café 東京 🌍\nx\ry\r\nz");
    form.append("item", "second");
    form.append("empty", new Blob([]), "empty.txt");
    form.append("data", binary, 'résumé"\n\r.bin');
    const body = make(form);
    const boundary = boundaryOf(body, label);
    if (!boundary) return;
    form.set("item", "changed");
    form.delete("data");
    form.append("late", "ignored");
    const clone = body.clone();
    check(clone.headers.get("content-type") === body.headers.get("content-type"),
      `${label} clone changed content-type`);
    check(!body.bodyUsed && !clone.bodyUsed, `${label} initially consumed`);
    const actual = new Uint8Array(await body.arrayBuffer());
    check(body.bodyUsed && !clone.bodyUsed, `${label} clone consumed with original`);
    const prefix = utf8(
      field(boundary, "item", "first") +
      field(boundary, "a%22b%0D%0Ac%0D%0Ad%0D%0Ae", "café 東京 🌍\r\nx\r\ny\r\nz") +
      field(boundary, "item", "second") +
      fileHeader(boundary, "empty", "empty.txt", "application/octet-stream") + crlf +
      fileHeader(boundary, "data", "résumé%22%0A%0D.bin", "application/x-forge")
    );
    const end = prefix.length + payload.length;
    equalBytes(actual.subarray(0, prefix.length), prefix, `${label} fields and file headers`);
    equalBytes(actual.subarray(prefix.length, end), payload, `${label} sliced binary`);
    const closing = `\r\n--${boundary}--`;
    const suffix = actual.subarray(end);
    equalBytes(suffix, utf8(closing + (suffix.length === closing.length + 2 ? crlf : "")),
      `${label} closing boundary`);
    const copy = new Uint8Array(await clone.arrayBuffer());
    check(clone.bodyUsed, `${label} clone bodyUsed`);
    equalBytes(copy, actual, `${label} clone bytes`);
    const simple = new FormData();
    simple.append("greeting", "héllo 世界");
    const explicit = make(simple, { "Content-Type": "application/x-custom" });
    check(explicit.headers.get("content-type") === "application/x-custom",
      `${label} explicit content-type overwritten`);
    const text = await explicit.text();
    const first = /^--([^\r\n]+)\r\n/.exec(text);
    const b = first && first[1];
    const expected = field(b, "greeting", "héllo 世界") + `--${b}--`;
    check(!!b && (text === expected || text === expected + crlf),
      `${label} explicit content-type body ${JSON.stringify(text.slice(0, 250))}`);
  }
  async function main() {
    for (const [label, make] of [
      ["Request", (body, headers) => new Request(url, { method: "POST", body, headers })],
      ["Response", (body, headers) => new Response(body, { headers })]
    ]) {
      try { await run(label, make); }
      catch (error) { check(false, `${label} ${error.stack || error}`); }
    }
  }
  try {
    await Promise.race([
      main(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout after 15000 ms")), 15000);
      })
    ]);
  } catch (error) {
    check(false, String(error));
  } finally {
    clearTimeout(timer);
  }
  if (failed) {
    log(`MULTIPART FAIL ${checks} checks, ${failed} failed`);
    if (typeof process !== "undefined") process.exitCode = 1;
  } else {
    log(`multipart done: ${checks} checks, 0 failed`);
  }
})();
