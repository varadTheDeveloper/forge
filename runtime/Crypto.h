#pragma once

// Cryptographic primitives for the web APIs (Phase 10.6, PHASE10_DESIGN.md
// section 10): random bytes and message digests.
//
// Forge does not implement cryptography itself. On Windows every primitive
// is the operating system's CNG (bcrypt.dll), the FIPS-validated provider
// (decision D7). On other systems (Linux arrives for 1.0, D3) random bytes
// come from getrandom() and the digests are not available yet.
// Tested in runtime/CryptoTest.cpp (the digest vectors on Windows only).

#include "forge-core/Types.h"

namespace forge::runtime::crypto
{

/// Fills `count` bytes with output of the system's cryptographically secure
/// random number generator. False only if the system generator fails.
[[nodiscard]]
bool RandomBytes(
    forge::core::u8* out,
    forge::core::Size count) noexcept;

enum class Hash
{
    Sha1,
    Sha256,
    Sha384,
    Sha512,
};

constexpr forge::core::Size kMaxDigestLength = 64;

[[nodiscard]]
constexpr forge::core::Size DigestLength(Hash hash) noexcept
{
    return hash == Hash::Sha1 ? 20 : hash == Hash::Sha256 ? 32 : hash == Hash::Sha384 ? 48 : 64;
}

/// Writes the digest of `count` bytes to `out` (DigestLength(hash) bytes).
/// False if the system cannot compute it (on Windows: never in practice;
/// elsewhere: not implemented yet).
[[nodiscard]]
bool Digest(
    Hash hash,
    const forge::core::u8* data,
    forge::core::Size count,
    forge::core::u8* out) noexcept;

} // namespace forge::runtime::crypto
