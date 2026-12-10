#include "runtime/Crypto.h"

#if defined(_WIN32)
#if !defined(WIN32_LEAN_AND_MEAN)
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <bcrypt.h>
// Linked with bcrypt.lib: moz.build (OS_LIBS) for Forge,
// tools/forge-core-tests.ps1 for the standalone test.
#else
#include <errno.h>
#include <sys/random.h>
#endif

namespace forge::runtime::crypto
{

using forge::core::Size;
using forge::core::u8;

#if defined(_WIN32)

namespace
{

// CNG takes ULONG lengths: work in pieces of at most this many bytes.
constexpr Size kMaxPiece = 0x40000000;

bool NtSuccess(NTSTATUS status) noexcept
{
    return status >= 0;
}

const wchar_t* AlgorithmId(Hash hash) noexcept
{
    switch (hash)
    {
    case Hash::Sha1:
        return BCRYPT_SHA1_ALGORITHM;
    case Hash::Sha256:
        return BCRYPT_SHA256_ALGORITHM;
    case Hash::Sha384:
        return BCRYPT_SHA384_ALGORITHM;
    case Hash::Sha512:
        return BCRYPT_SHA512_ALGORITHM;
    }

    return BCRYPT_SHA256_ALGORITHM;
}

} // namespace

bool RandomBytes(u8* out, Size count) noexcept
{
    while (count > 0)
    {
        const Size piece = count < kMaxPiece ? count : kMaxPiece;

        if (!NtSuccess(BCryptGenRandom(nullptr, out, static_cast<ULONG>(piece), BCRYPT_USE_SYSTEM_PREFERRED_RNG)))
        {
            return false;
        }

        out += piece;
        count -= piece;
    }

    return true;
}

bool Digest(Hash hash, const u8* data, Size count, u8* out) noexcept
{
    BCRYPT_ALG_HANDLE algorithm = nullptr;

    if (!NtSuccess(BCryptOpenAlgorithmProvider(&algorithm, AlgorithmId(hash), nullptr, 0)))
    {
        return false;
    }

    BCRYPT_HASH_HANDLE handle = nullptr;
    bool ok = NtSuccess(BCryptCreateHash(algorithm, &handle, nullptr, 0, nullptr, 0, 0));

    while (ok && count > 0)
    {
        const Size piece = count < kMaxPiece ? count : kMaxPiece;
        // BCryptHashData does not write to its input; the cast is its API.
        ok = NtSuccess(BCryptHashData(handle, const_cast<PUCHAR>(data), static_cast<ULONG>(piece), 0));
        data += piece;
        count -= piece;
    }

    if (ok)
    {
        ok = NtSuccess(BCryptFinishHash(handle, out, static_cast<ULONG>(DigestLength(hash)), 0));
    }

    if (handle != nullptr)
    {
        BCryptDestroyHash(handle);
    }

    BCryptCloseAlgorithmProvider(algorithm, 0);
    return ok;
}

#else

bool RandomBytes(u8* out, Size count) noexcept
{
    while (count > 0)
    {
        const ssize_t got = getrandom(out, count, 0);

        if (got < 0)
        {
            if (errno == EINTR)
            {
                continue;
            }

            return false;
        }

        out += got;
        count -= static_cast<Size>(got);
    }

    return true;
}

bool Digest(Hash, const u8*, Size, u8*) noexcept
{
    return false;
}

#endif

} // namespace forge::runtime::crypto
