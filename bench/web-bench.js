async function runWebBenchmarks() {
  async function measure(name, workload) {
    await workload();
    await workload();
    const start = performance.now();
    const checksum = await workload();
    const ms = performance.now() - start;
    console.log(JSON.stringify({ name, ms, checksum }));
  }

  const records = Array.from({ length: 256 }, (_, i) => ({
    id: i,
    name: `Benchmark record ${i}`,
    active: i % 3 !== 0,
    tags: ["forge", "runtime", `group-${i % 16}`],
    metrics: { count: i * 17, score: i / 8 },
    description: "Portable JavaScript runtime benchmark payload."
  }));

  await measure("JSON roundtrip 256 records x128", () => {
    let checksum = 0;
    for (let i = 0; i < 128; i++) {
      const json = JSON.stringify(records);
      const parsed = JSON.parse(json);
      checksum += json.length + parsed.length + parsed[i].metrics.count;
    }
    return checksum;
  });

  const bytes = new Uint8Array(65536);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = (i * 31 + 17) & 255;
  }

  await measure("SHA-256 64 KiB x128", async () => {
    let checksum = 0;
    for (let i = 0; i < 128; i++) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      for (let j = 0; j < digest.length; j++) checksum += digest[j];
    }
    return checksum;
  });

  await measure("ReadableStream 4096 chunks x64 B", async () => {
    const stream = new ReadableStream({
      start(controller) {
        for (let i = 0; i < 4096; i++) {
          const offset = (i % 1024) * 64;
          controller.enqueue(bytes.subarray(offset, offset + 64));
        }
        controller.close();
      }
    });
    const reader = stream.getReader();
    let checksum = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      checksum += value.byteLength + value[0] + value[63];
    }
    reader.releaseLock();
    return checksum;
  });

  await measure("URL parse + searchParams x10000", () => {
    let checksum = 0;
    for (let i = 0; i < 10000; i++) {
      const url = new URL(`https://example.com/items/${i}?id=${i}&q=hello+world&lang=en#top`);
      const params = url.searchParams;
      checksum += url.pathname.length + Number(params.get("id"));
      checksum += params.get("q").length + params.get("lang").length;
    }
    return checksum;
  });

  const body = bytes.subarray(0, 4096);
  await measure("Request + Response arrayBuffer 4 KiB each x512", async () => {
    let checksum = 0;
    for (let i = 0; i < 512; i++) {
      const request = new Request("https://example.com/upload", {
        method: "POST",
        body
      });
      const response = new Response(body);
      const a = new Uint8Array(await request.arrayBuffer());
      const b = new Uint8Array(await response.arrayBuffer());
      checksum += a.byteLength + b.byteLength + a[i] + b[b.length - 1 - i];
    }
    return checksum;
  });
}

runWebBenchmarks().catch(error => console.log("FAILED " + error));
