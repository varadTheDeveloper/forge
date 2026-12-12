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

BCRYPT_ALG_HANDLE AlgorithmHandle(Hash hash, bool keyed) noexcept
{
    switch (hash)
    {
    case Hash::Sha1:
        return keyed ? BCRYPT_HMAC_SHA1_ALG_HANDLE : BCRYPT_SHA1_ALG_HANDLE;
    case Hash::Sha256:
        return keyed ? BCRYPT_HMAC_SHA256_ALG_HANDLE : BCRYPT_SHA256_ALG_HANDLE;
    case Hash::Sha384:
        return keyed ? BCRYPT_HMAC_SHA384_ALG_HANDLE : BCRYPT_SHA384_ALG_HANDLE;
    case Hash::Sha512:
        return keyed ? BCRYPT_HMAC_SHA512_ALG_HANDLE : BCRYPT_SHA512_ALG_HANDLE;
    }

    return nullptr;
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

static bool ComputeHash(Hash hash, const u8* key, Size keyLength,
                        const u8* data, Size count, u8* out) noexcept
{
    // Windows 10 and later provide predefined handles for the SHA algorithms.
    BCRYPT_ALG_HANDLE algorithm = AlgorithmHandle(hash, key != nullptr);

    if (algorithm == nullptr)
    {
        return false;
    }

    BCRYPT_HASH_HANDLE handle = nullptr;
    bool ok = NtSuccess(BCryptCreateHash(algorithm, &handle, nullptr, 0,
                                         const_cast<PUCHAR>(key), static_cast<ULONG>(keyLength), 0));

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

    return ok;
}

bool Digest(Hash hash, const u8* data, Size count, u8* out) noexcept
{
    return ComputeHash(hash, nullptr, 0, data, count, out);
}

bool Hmac(Hash hash, const u8* key, Size keyLength, const u8* data, Size count, u8* out) noexcept
{
    if (key == nullptr || keyLength == 0 || keyLength > 0xFFFFFFFFu)
    {
        return false;
    }

    return ComputeHash(hash, key, keyLength, data, count, out);
}

bool AesGcm(bool decrypt, const u8* key, Size keyLength, const u8* iv, Size ivLength,
            const u8* aad, Size aadLength, const u8* input, Size inputLength,
            Size tagLength, u8* output, Size outputLength) noexcept
{
    if (!key || (keyLength != 16 && keyLength != 24 && keyLength != 32) ||
        !iv || ivLength != 12 || tagLength < 12 || tagLength > 16 ||
        (aadLength && !aad) || (inputLength && !input) || (outputLength && !output) ||
        inputLength > 0xFFFFFFFFu || outputLength > 0xFFFFFFFFu || aadLength > 0xFFFFFFFFu ||
        (decrypt ? inputLength < tagLength || inputLength - tagLength != outputLength
                 : outputLength < tagLength || outputLength - tagLength != inputLength))
    {
        return false;
    }

    BCRYPT_KEY_HANDLE handle = nullptr;
    if (!NtSuccess(BCryptGenerateSymmetricKey(BCRYPT_AES_GCM_ALG_HANDLE, &handle, nullptr, 0,
                                               const_cast<PUCHAR>(key), static_cast<ULONG>(keyLength), 0)))
    {
        return false;
    }

    BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO info;
    BCRYPT_INIT_AUTH_MODE_INFO(info);
    info.pbNonce = const_cast<PUCHAR>(iv);
    info.cbNonce = static_cast<ULONG>(ivLength);
    info.pbAuthData = const_cast<PUCHAR>(aad);
    info.cbAuthData = static_cast<ULONG>(aadLength);
    info.pbTag = decrypt ? const_cast<PUCHAR>(input + outputLength) : output + inputLength;
    info.cbTag = static_cast<ULONG>(tagLength);

    // For an empty message CNG authenticates AAD with two null data pointers.
    const auto length = static_cast<ULONG>(decrypt ? outputLength : inputLength);
    ULONG written = 0;
    const auto crypt = decrypt ? BCryptDecrypt : BCryptEncrypt;
    const NTSTATUS status = crypt(handle, length ? const_cast<PUCHAR>(input) : nullptr,
                                  length, &info, nullptr, 0, length ? output : nullptr,
                                  length, &written, 0);
    BCryptDestroyKey(handle);
    if (!NtSuccess(status) || written != length)
    {
        if (outputLength)
        {
            SecureZeroMemory(output, outputLength);
        }
        return false;
    }
    return true;
}

bool Derive(const Derivation& d) noexcept
{
    const auto algorithm = AlgorithmHandle(d.hash, true);
    if (!algorithm || !d.output || !d.outputLength || d.outputLength > 0xFFFFFFFFu ||
        d.secretLength > 0xFFFFFFFFu || d.saltLength > 0xFFFFFFFFu || d.infoLength > 0xFFFFFFFFu ||
        (!d.secret && d.secretLength) || (!d.salt && d.saltLength) || (!d.info && d.infoLength))
    {
        return false;
    }

    u8 empty = 0;
    auto* secret = d.secretLength ? d.secret : &empty;
    auto* salt = d.saltLength ? d.salt : &empty;
    const auto secretLength = static_cast<ULONG>(d.secretLength);
    const auto saltLength = static_cast<ULONG>(d.saltLength);
    const auto length = static_cast<ULONG>(d.outputLength);
    if (!d.hkdf)
    {
        return d.iterations != 0 && NtSuccess(BCryptDeriveKeyPBKDF2(
            algorithm, secret, secretLength, salt, saltLength, d.iterations, d.output, length, 0));
    }

    if (length > 255 * DigestLength(d.hash))
    {
        return false;
    }

    BCRYPT_KEY_HANDLE key = nullptr;
    if (!NtSuccess(BCryptGenerateSymmetricKey(BCRYPT_HKDF_ALG_HANDLE, &key, nullptr, 0,
                                               secret, secretLength, 0)))
    {
        return false;
    }

    const wchar_t* name = d.hash == Hash::Sha1 ? BCRYPT_SHA1_ALGORITHM :
                          d.hash == Hash::Sha256 ? BCRYPT_SHA256_ALGORITHM :
                          d.hash == Hash::Sha384 ? BCRYPT_SHA384_ALGORITHM : BCRYPT_SHA512_ALGORITHM;
    const auto nameBytes = static_cast<ULONG>((wcslen(name) + 1) * sizeof(wchar_t));
    BCryptBuffer info = {static_cast<ULONG>(d.infoLength), KDF_HKDF_INFO, d.info};
    BCryptBufferDesc parameters = {BCRYPTBUFFER_VERSION, d.infoLength ? 1u : 0u, &info};
    ULONG written = 0;
    const bool ok = NtSuccess(BCryptSetProperty(key, BCRYPT_HKDF_HASH_ALGORITHM,
        reinterpret_cast<PUCHAR>(const_cast<wchar_t*>(name)), nameBytes, 0)) &&
        NtSuccess(BCryptSetProperty(key, BCRYPT_HKDF_SALT_AND_FINALIZE, salt, saltLength, 0)) &&
        NtSuccess(BCryptKeyDerivation(key, &parameters, d.output, length, &written, 0)) &&
        written == length;
    BCryptDestroyKey(key);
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

bool Hmac(Hash, const u8*, Size, const u8*, Size, u8*) noexcept
{
    return false;
}

bool AesGcm(bool, const u8*, Size, const u8*, Size, const u8*, Size,
            const u8*, Size, Size, u8*, Size) noexcept
{
    return false;
}

bool Derive(const Derivation&) noexcept
{
    return false;
}

bool Digest(Hash, const u8*, Size, u8*) noexcept
{
    return false;
}

#endif

} // namespace forge::runtime::crypto
