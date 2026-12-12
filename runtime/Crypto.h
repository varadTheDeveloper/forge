#pragma once

// Cryptographic primitives for the web APIs (Phase 10.6, PHASE10_DESIGN.md
// sections 10 and 11): random bytes, digests, HMAC and AES-GCM.
//
// Forge delegates randomness and digests on Windows to the operating
// system's CNG (bcrypt.dll). On Linux, random bytes come from getrandom().
// Digests are currently available on Windows.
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

/// Compute a full-length HMAC using a nonempty raw secret.
[[nodiscard]]
bool Hmac(Hash hash, const forge::core::u8* key, forge::core::Size keyLength,
          const forge::core::u8* data, forge::core::Size count,
          forge::core::u8* out) noexcept;

/// RFC 3394. Output must be separate and exactly eight bytes longer
/// for wrapping or eight bytes shorter for unwrapping.
[[nodiscard]]
bool AesWrap(bool unwrap, const forge::core::u8* key, forge::core::Size keyLength,
             const forge::core::u8* input, forge::core::Size length,
             forge::core::u8* output, forge::core::Size capacity) noexcept;

/// AES-CBC with PKCS#7 padding when counterBits is zero, AES-CTR otherwise.
/// CBC encryption needs space through the next full block. Other operations
/// use inputLength bytes of storage. Only written bytes may be published.
[[nodiscard]]
bool AesBlocks(bool decrypt, unsigned counterBits,
               const forge::core::u8* key, forge::core::Size keyLength,
               const forge::core::u8* iv, forge::core::Size ivLength,
               const forge::core::u8* input, forge::core::Size inputLength,
               forge::core::u8* output, forge::core::Size capacity,
               forge::core::Size& written) noexcept;

/// Windows AES-GCM. Ciphertext includes the trailing authentication tag.
/// Input and output must be distinct. Output must have exactly the required size.
[[nodiscard]]
bool AesGcm(bool decrypt, const forge::core::u8* key, forge::core::Size keyLength,
            const forge::core::u8* iv, forge::core::Size ivLength,
            const forge::core::u8* aad, forge::core::Size aadLength,
            const forge::core::u8* input, forge::core::Size inputLength,
            forge::core::Size tagLength, forge::core::u8* output, forge::core::Size outputLength) noexcept;

/// Derive key bytes using the Windows CNG HKDF or PBKDF2 provider.
/// All input and output storage belongs to the caller.
struct Derivation
{
    Hash hash;
    bool hkdf;
    forge::core::u32 iterations;
    forge::core::u8* secret;
    forge::core::Size secretLength;
    forge::core::u8* salt;
    forge::core::Size saltLength;
    forge::core::u8* info;
    forge::core::Size infoLength;
    forge::core::u8* output;
    forge::core::Size outputLength;
};

[[nodiscard]]
bool Derive(const Derivation& request) noexcept;

} // namespace forge::runtime::crypto
