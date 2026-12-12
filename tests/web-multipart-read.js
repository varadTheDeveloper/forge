"use strict";

(async () => {
  let checks = 0;
  const timer = setTimeout(() => { throw new Error("MULTIPART-READ FAIL timeout"); }, 10000);
  function check(condition, label) {
    if (!condition) throw new Error(label);
    checks++;
  }

  const type = "multipart/form-data; boundary=forge";
  function message(body, contentType = type) {
    return new Response(body, { headers: { "Content-Type": contentType } });
  }
  async function invalid(body, label, contentType = type) {
    const response = message(body, contentType);
    try {
      await response.formData();
    } catch (error) {
      check(error instanceof TypeError, label + " TypeError");
      check(response.bodyUsed, label + " consumed body");
      return;
    }
    throw new Error("accepted " + label);
  }

  try {
    const data = new FormData();
    data.append("x", "first");
    data.append("x", "second");
    data.append("name\nquote\"", "one\ntwo");
    data.append("unicode", "\u65e5\u672c\ud83d\ude80");
    const bytes = Uint8Array.from({length: 131101}, (_, i) => (i * 41) & 255);
    data.append("upload", new Blob([bytes], { type: "application/x-test" }), "report\n\".bin");
    data.append("empty", new Blob([]), "empty.dat");
    const request = new Request("https://example.test", { method: "POST", body: data });
    const copy = request.clone();
    for (const body of [request, copy, new Response(data)]) {
      const decoded = await body.formData();
      check(decoded instanceof FormData, "form brand");
      check(decoded.getAll("x").join() === "first,second", "ordered repeat");
      check(decoded.get("name\r\nquote\"") === "one\r\ntwo", "normalized name and value");
      check(decoded.get("unicode") === data.get("unicode"), "utf8");
      const file = decoded.get("upload");
      check(file instanceof File, "file brand");
      check(file.name === "report\n\".bin", "filename escapes");
      check(file.type === "application/x-test", "content type");
      check(file.size === bytes.length, "file size");
      check((await file.bytes()).every((n, i) => n === bytes[i]), "binary data");
      check(decoded.get("empty").size === 0, "empty file");
      check(body.bodyUsed, "body consumed");
    }

    const head = '--forge\r\nContent-Disposition: form-data; name="field"\r\n\r\n';
    const end = '\r\n--forge--\r\n';
    const result = await message(head + "value" + end, 'multipart/form-data; boundary="forge"').formData();
    check(result.get("field") === "value", "quoted boundary");
    const empty = await new Response(new FormData()).formData();
    check([...empty].length === 0, "empty form");
    await invalid(head + "value", "missing terminator");
    await invalid(head + end, "missing boundary parameter", "multipart/form-data");
    await invalid(head + end, "wrong delimiter", "multipart/form-data; boundary=other");
    await invalid("--forge\r\nX-Test: x\r\n\r\nvalue" + end, "missing disposition");
    await invalid('--forge\r\nContent-Disposition: form-data\r\n\r\nvalue' + end, "missing name");
    console.log("multipart-read done: " + checks + " checks, 0 failed");
  } finally {
    clearTimeout(timer);
  }
})().catch(error => { console.log("MULTIPART-READ FAIL " + error); throw error; });
