// Measure rejection cost separately from successful verification. Timing is
// diagnostic only. Do not use a machine-specific threshold as a pass condition.
const subtle = crypto.subtle;
const key = await subtle.importKey("raw", new Uint8Array(32), { name: "HMAC", hash: "SHA-256" },
                                   false, ["sign", "verify"]);
const message = new Uint8Array(4 * 1024 * 1024);
const valid = new Uint8Array(await subtle.sign("HMAC", key, message));
const incorrect = valid.slice();
incorrect[incorrect.length - 1] ^= 1;
const longer = new Uint8Array(valid.length + 1);
longer.set(valid);

for (const [label, tag, expected] of [
  ["short", valid.subarray(1), false],
  ["long", longer, false],
  ["incorrect", incorrect, false],
  ["valid", valid, true],
]) {
  const samples = [];
  for (let run = 0; run < 7; run++) {
    const start = performance.now();
    for (let i = 0; i < 12; i++) {
      if (await subtle.verify("HMAC", key, tag, message) !== expected) {
        throw new Error("Unexpected verification result for " + label);
      }
    }
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  console.log(label + " median for 12 verifications (ms): " + samples[3].toFixed(1));
}
