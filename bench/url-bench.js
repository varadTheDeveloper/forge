// Standalone batch for alternating baseline and candidate binaries.
"use strict";

function run(readParams) {
  let checksum = 0;
  for (let i = 0; i < 10000; ++i) {
    const url = new URL(`https://example.com/items/${i}?id=${i}&q=hello+world&lang=en#top`);
    checksum += url.pathname.length;
    if (readParams) {
      const params = url.searchParams;
      checksum += Number(params.get("id")) + params.get("q").length + params.get("lang").length;
    }
  }
  return checksum;
}

for (const readParams of [false, true]) {
  const expected = run(readParams);
  run(readParams);
  const start = performance.now();
  const checksum = run(readParams);
  const ms = performance.now() - start;
  if (expected !== checksum) throw new Error("Unstable URL checksum");
  console.log(JSON.stringify({ readParams, ms, checksum }));
}
