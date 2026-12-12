#!/usr/bin/env bash
# Builds and runs forge-core's portable unit tests with g++ under
# AddressSanitizer and UndefinedBehaviorSanitizer (Phase 7.9). Windows-only
# components (File, Socket, threads, IOCP) are covered by
# forge-core-tests.ps1 on a Windows runner instead.
#
# Usage (from the repository root): tools/ci/forge-core-tests.sh
set -euo pipefail

cd "$(dirname "$0")/../../forge-core"
out="${TMPDIR:-/tmp}/forge-core-tests"
mkdir -p "$out"

# Built twice: C++17 (forge-core's own standard) and C++20 (how the real
# ESR 153 mach build compiles everything, Phase 7.95). Code must pass both.
common=(-fno-exceptions -g -O1 -Wall -Wextra
        -fsanitize=address,undefined -fno-sanitize-recover=all)
mem=(memory/DefaultAllocator.cpp memory/detail/AllocationBackend.cpp)

# OverflowTest deliberately asks for impossible allocations; ASan must
# return null for those instead of aborting.
export ASAN_OPTIONS=allocator_may_return_null=1

failures=0

for std in c++17 c++20; do
  for t in ArrayTest ErasedCallableTest HashMapTest HashSetTest IpAddressTest \
           OverflowTest PathTest QueueTest StackTest StringTest; do
    exe="$out/$t-$std"
    if g++ -std=$std "${common[@]}" "$t.cpp" "${mem[@]}" -o "$exe" && "$exe" > "$exe.log" 2>&1; then
      echo "[forge-core] $t ($std) PASS"
    else
      echo "[forge-core] $t ($std) FAIL"
      cat "$exe.log" 2>/dev/null || true
      failures=$((failures + 1))
    fi
  done
done

# Phase 8.2: Kavach's portable path rules (kavach/PathRules.cpp). They live
# outside forge-core, so they build from the repository root.
for std in c++17 c++20; do
  exe="$out/PathRulesTest-$std"
  if (cd .. && g++ -std=$std "${common[@]}" -iquote . kavach/PathRulesTest.cpp kavach/PathRules.cpp \
        forge-core/memory/DefaultAllocator.cpp forge-core/memory/detail/AllocationBackend.cpp \
        -o "$exe") && "$exe" > "$exe.log" 2>&1; then
    echo "[kavach] PathRulesTest ($std) PASS"
  else
    echo "[kavach] PathRulesTest ($std) FAIL"
    cat "$exe.log" 2>/dev/null || true
    failures=$((failures + 1))
  fi
done

# Phase 9.1 and 9.2: portable runtime code (module specifiers, the JSON
# parser, forge.json), string code like the path rules.
runtime_test() {
  local name="$1"; shift
  for std in c++17 c++20; do
    exe="$out/$name-$std"
    if (cd .. && g++ -std=$std "${common[@]}" -iquote . "runtime/$name.cpp" "$@" \
          forge-core/memory/DefaultAllocator.cpp forge-core/memory/detail/AllocationBackend.cpp \
          -o "$exe") && "$exe" > "$exe.log" 2>&1; then
      echo "[runtime] $name ($std) PASS"
    else
      echo "[runtime] $name ($std) FAIL"
      cat "$exe.log" 2>/dev/null || true
      failures=$((failures + 1))
    fi
  done
}

runtime_test ModuleSpecifierTest runtime/ModuleSpecifier.cpp
runtime_test JsonTest runtime/Json.cpp
runtime_test ManifestTest runtime/Manifest.cpp runtime/Json.cpp
# Phase 10.1: UTF-8, the other TextDecoder encodings, base64.
runtime_test EncodingTest runtime/Encoding.cpp
# Phase 10.5: the URL parser, IDNA and NFC, against the vendored WPT data.
runtime_test UrlTest runtime/Url.cpp runtime/Idna.cpp runtime/Ucd.cpp runtime/Encoding.cpp
# Phase 10.6: random bytes (getrandom); the digests are Windows-only (CNG)
# for now, and the test checks that they say so here.
runtime_test CryptoTest runtime/Crypto.cpp

# Phase 10.1: the web API script embedded in C++ matches its source.
if (cd .. && python3 tools/gen-webapis.py --check); then
  echo "[runtime] WebApis.js.inc PASS"
else
  echo "[runtime] WebApis.js.inc FAIL"
  failures=$((failures + 1))
fi

if [ "$failures" -ne 0 ]; then
  echo "[forge-core] $failures FAILED"
  exit 1
fi

echo "[forge-core] ALL PASSED"
