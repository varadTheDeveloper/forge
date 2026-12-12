# Manual tests

## Offline Windows checks

From the repository root in PowerShell 7, run
`./tools/check-local.ps1 -Python C:\mozilla-build\python3\python3.exe`
for syntax, generated sources, WPT coverage and TypeScript. Node 24 or newer,
Python and an npm cache containing TypeScript 5.9.3 are required.
The syntax checker uses Node's experimental VM modules to parse the
tests in a single process without executing them.

The engine owner can add `-Build -InstallDir ../build/bin` to build
the already provisioned engine, run the self-test and runtime suite,
then compare all manual interoperability cases against Node. Use
`-EngineDir` for a separate engine checkout. Add `-Core` for MSVC unit
and smoke tests. Linux sanitizer and fuzz jobs still run separately.

## Console tests

These need a person at a console, so `run-runtime-tests.ps1` cannot run them.

| Script | What to do | Expected |
|---|---|---|
| `sigint-listener.js` | Run it, press Ctrl+C once. | Prints `got SIGINT`, then `cleaned up`, exits with code 0. |
| `sigint-default.js` | Run it, press Ctrl+C once. | The busy loop stops at once; exit code 130 (`echo $LASTEXITCODE`). |
| `sigint-stuck.js` | Run it, press Ctrl+C twice. | The listener never gets to run (the loop is busy); the second Ctrl+C ends the process with code 130. |
| `unicode.js` | Run it in Windows Terminal and in the old console window. | Every line shows the same characters as the comments in the file. |

## Optional Windows HMAC checks

Run these from the repository root with a local Forge build.

- `node tests/manual/hmac-interop.mjs path/to/forge.exe` checks 220 cases
  against Node's HMAC implementation. It requires Node.js.
- `path/to/forge.exe tests/manual/hmac-verify.js` measures twelve SHA-256
  verifications of a 4 MiB message per sample. Short and long tags skip the
  hash. Valid and incorrect 32-byte tags both require the complete message.
  Compare medians on the same machine. A displayed zero can reflect timer
  resolution.

## AES wrapping interoperability

Run `node tests/manual/aes-wrap-interop.mjs path/to/forge.exe` to check raw AES-KW and AES-GCM JWK wrapping in both directions across all AES key sizes.

## AES-CBC and AES-CTR interoperability

Run `node tests/manual/aes-cbc-ctr-interop.mjs path/to/forge.exe` from the repository root to compare encryption and decryption with Node.

## AES-GCM interoperability

Run `node tests/manual/aes-gcm-interop.mjs path/to/forge.exe` on Windows.
The 270 cases cover three key sizes, five tag sizes, empty and nonempty
associated data, and ciphertext lengths around block boundaries. Every
case also checks that changing the tag causes authentication to fail.

## Compression interoperability

Run `node tests/manual/compression-interop.mjs path/to/forge.exe` to check
gzip, deflate and raw deflate in both directions with Node. It covers
repetitive and pseudorandom data around the native block boundaries.

## Key derivation

Run `node tests/manual/kdf-interop.mjs path/to/forge.exe` to compare
640 HKDF and PBKDF2 cases with Node using public test inputs. The small
iteration counts keep the tests quick and are for test use only.

## Standalone Headers

Run `node tests/manual/headers-interop.mjs path/to/forge.exe` for deterministic
mutation, lookup and iteration comparisons. The separate Forge suite
`tests/web-headers-edge.js` checks Web IDL enumerable record properties and
Fetch's comma separator for header lookup. Node 24.11.1 includes a hidden
record property and joins repeated Cookie values with a semicolon.

## In-memory Response

Run `node tests/manual/response-interop.mjs path/to/forge.exe` with Node 24 or newer.
The harness compares metadata and both cloned bodies on Node 24 and 26. Two repeated-BOM
cases use the Encoding Standard's single-BOM rule and report any difference
from Node separately.
