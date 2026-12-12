// Diagnostic only. Run with Forge on Windows. The interval should keep
// advancing while a worker processes this public test input.
const key = await crypto.subtle.importKey("raw", new Uint8Array(32), "PBKDF2", false, ["deriveBits"]);
const params = { name: "PBKDF2", hash: "SHA-256", salt: new Uint8Array(16), iterations: 250000 };
let ticks = 0;
const pending = crypto.subtle.deriveBits(params, key, 256);
const interval = setInterval(() => ticks++, 1);
try {
  const result = await pending;
  console.log("PBKDF2 bytes", result.byteLength, "timer ticks", ticks);
} finally {
  clearInterval(interval);
}
