// Standalone test for runtime/Crypto (Phase 10.6): random bytes everywhere,
// and the SHA digests against FIPS 180-4 example vectors on Windows (CNG;
// elsewhere the digests are not available yet and the test says so).
//
// Build (g++/clang, from the repository root):
//   g++ -std=c++17 -fno-exceptions -fsanitize=address,undefined -iquote .
//       runtime/CryptoTest.cpp runtime/Crypto.cpp
// Build (MSVC): cl /std:c++17 /EHs- /I.. ..\runtime\CryptoTest.cpp ..\runtime\Crypto.cpp /link bcrypt.lib

#include "runtime/Crypto.h"

#include <cstdio>
#include <cstring>

using namespace forge::core;
using namespace forge::runtime::crypto;

namespace
{

int g_failures = 0;
int g_checks = 0;

void Check(bool condition, const char* what)
{
    ++g_checks;

    if (!condition)
    {
        std::fprintf(stderr, "  check failed: %s\n", what);
        ++g_failures;
    }
}

[[maybe_unused]] bool Hex(const u8* bytes, Size count, const char* expected)
{
    static const char kHex[] = "0123456789abcdef";

    if (std::strlen(expected) != count * 2)
    {
        return false;
    }

    for (Size i = 0; i < count; ++i)
    {
        if (expected[2 * i] != kHex[bytes[i] >> 4] || expected[2 * i + 1] != kHex[bytes[i] & 0xF])
        {
            return false;
        }
    }

    return true;
}

void TestRandom()
{
    u8 a[64] = {};
    u8 b[64] = {};
    Check(RandomBytes(a, sizeof a) && RandomBytes(b, sizeof b), "RandomBytes succeeds");
    Check(std::memcmp(a, b, sizeof a) != 0, "two random blocks differ");
    Check(RandomBytes(a, 0), "zero bytes is fine");

    // Every byte value appears in 64 KiB of output (a smoke test, not a
    // statistical one: the chance of a miss is about 256 * e^-256).
    static u8 big[65536];
    Check(RandomBytes(big, sizeof big), "64 KiB");
    bool seen[256] = {};

    for (u8 v : big)
    {
        seen[v] = true;
    }

    bool all = true;

    for (bool s : seen)
    {
        all = all && s;
    }

    Check(all, "every byte value appears");
}

#if defined(_WIN32)
void TestHmac()
{
    // RFC 4231 test cases 1 and 6 cover both sides of the SHA-256 block size.
    u8 key[131];
    u8 tag[kMaxDigestLength];
    std::memset(key, 0x0b, 20);
    const auto* message = reinterpret_cast<const u8*>("Hi There");
    Check(Hmac(Hash::Sha256, key, 20, message, 8, tag) &&
          Hex(tag, 32, "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"),
          "HMAC-SHA-256, 20-byte key");

    std::memset(key, 0xaa, sizeof key);
    const char longCase[] = "Test Using Larger Than Block-Size Key - Hash Key First";
    Check(Hmac(Hash::Sha256, key, sizeof key, reinterpret_cast<const u8*>(longCase), sizeof longCase - 1, tag) &&
          Hex(tag, 32, "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"),
          "HMAC-SHA-256, 131-byte key");
    Check(!Hmac(Hash::Sha256, key, 0, message, 8, tag), "empty HMAC key is refused");
    Check(!Hmac(Hash::Sha256, nullptr, 1, message, 8, tag), "missing HMAC key is refused");
}

void TestAesWrap()
{
    u8 key[16], data[16], wrapped[24], decoded[16];
    for (unsigned i = 0; i < 16; ++i)
    {
        key[i] = static_cast<u8>(i);
        data[i] = static_cast<u8>(17 * i);
    }
    Check(AesWrap(false, key, 16, data, 16, wrapped, 24) &&
          Hex(wrapped, 24, "1fa68b0a8112b447aef34bd8fb5a7b829d3e862371d2cfe5"), "RFC 3394 wrap");
    Check(AesWrap(true, key, 16, wrapped, 24, decoded, 16) &&
          Hex(decoded, 16, "00112233445566778899aabbccddeeff"), "RFC 3394 unwrap");
    wrapped[0] ^= 1;
    Check(!AesWrap(true, key, 16, wrapped, 24, decoded, 16) &&
          Hex(decoded, 16, "00000000000000000000000000000000"), "KW clears failed output");
    Check(!AesWrap(false, key, 16, data, 16, wrapped, 16), "KW requires room for integrity value");
}

void TestAesBlocks()
{
    const u8 key[16] = {};
    const u8 iv[16] = {};
    const u8 data[33] = {};
    u8 out[48] = {};
    Size written = 0;
    Check(AesBlocks(false, 128, key, 16, iv, 16, data, 16, out, 16, written) &&
          written == 16 && Hex(out, 16, "66e94bd4ef8a2c3b884cfa59ca342b2e"), "CTR zero block");
    Check(!AesBlocks(false, 1, key, 16, iv, 16, data, 33, out, 33, written), "CTR counter exhausted");
    Check(AesBlocks(false, 0, key, 16, iv, 16, nullptr, 0, out, 16, written) &&
          written == 16, "CBC empty input pads one block");
    u8 decoded[16] = {};
    Check(AesBlocks(true, 0, key, 16, iv, 16, out, 16, decoded, 16, written) &&
          written == 0, "CBC strips full block of padding");
    Check(!AesBlocks(true, 0, key, 16, iv, 15, out, 16, decoded, 16, written), "CBC rejects short IV");
}

void TestAesGcm()
{
    // GCM known answers for an all-zero AES-128 key and 96-bit nonce.
    const u8 key[16] = {};
    const u8 iv[12] = {};
    const u8 plain[16] = {};
    u8 sealed[32] = {};
    u8 opened[16] = {};
    Check(AesGcm(false, key, 16, iv, 12, nullptr, 0, nullptr, 0, 16, sealed, 16) &&
          Hex(sealed, 16, "58e2fccefa7e3061367f1d57a4e7455a"), "GCM empty message");
    Check(AesGcm(true, key, 16, iv, 12, nullptr, 0, sealed, 16, 16, nullptr, 0), "GCM empty open");
    Check(AesGcm(false, key, 16, iv, 12, nullptr, 0, plain, 16, 16, sealed, 32) &&
          Hex(sealed, 32, "0388dace60b6a392f328c2b971b2fe78ab6e47d42cec13bdf53a67b21257bddf"),
          "GCM one block");
    Check(AesGcm(true, key, 16, iv, 12, nullptr, 0, sealed, 32, 16, opened, 16) &&
          !std::memcmp(opened, plain, 16), "GCM open");
    sealed[31] ^= 1;
    std::memset(opened, 1, 16);
    Check(!AesGcm(true, key, 16, iv, 12, nullptr, 0, sealed, 32, 16, opened, 16) &&
          !std::memcmp(opened, plain, 16), "GCM failed authentication clears output");
    Check(!AesGcm(false, key, 16, iv, 12, nullptr, 0, plain, 16, 16, sealed, 31), "GCM short output");
}

void TestDerivation()
{
    u8 password[] = "password";
    u8 salt[] = "salt";
    u8 output[42] = {};
    Derivation d = {Hash::Sha1, false, 2, password, 8, salt, 4, nullptr, 0, output, 20};
    Check(Derive(d) && Hex(output, 20, "ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957"), "RFC 6070");
    d.iterations = 0;
    Check(!Derive(d), "zero PBKDF2 iterations");
    u8 ikm[22];
    std::memset(ikm, 0x0b, sizeof(ikm));
    d = {Hash::Sha256, true, 0, ikm, 22, nullptr, 0, nullptr, 0, output, 42};
    Check(Derive(d) && Hex(output, 42, "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d"
                                      "9d201395faa4b61a96c8"), "RFC 5869 empty salt and info");
    d.outputLength = 255 * 32 + 1;
    Check(!Derive(d), "oversize HKDF output");
}

void TestDigests()
{
    struct Case
    {
        Hash hash;
        const char* input;
        const char* expected;
    };

    u8 unused[kMaxDigestLength] = {};
    Check(!Digest(static_cast<Hash>(99), nullptr, 0, unused), "unknown hash is rejected");

    const Case cases[] = {
        { Hash::Sha1, "abc", "a9993e364706816aba3e25717850c26c9cd0d89d" },
        { Hash::Sha256, "abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" },
        { Hash::Sha384, "abc",
          "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7" },
        { Hash::Sha512, "abc",
          "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd"
          "454d4423643ce80e2a9ac94fa54ca49f" },
        { Hash::Sha256, "", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" },
    };

    for (const Case& c : cases)
    {
        u8 out[kMaxDigestLength];
        const bool ok = Digest(c.hash, reinterpret_cast<const u8*>(c.input), std::strlen(c.input), out);
        Check(ok && Hex(out, DigestLength(c.hash), c.expected), c.expected);
    }
}

#endif

} // namespace

int main()
{
    TestRandom();

#if defined(_WIN32)
    TestAesWrap();
    TestAesBlocks();
    TestAesGcm();
    TestDerivation();
    TestDigests();
    TestHmac();
#else
    u8 out[kMaxDigestLength];
    Check(!Digest(Hash::Sha256, nullptr, 0, out), "digests are not available outside Windows yet");
    std::printf("CryptoTest: digests not checked (they use Windows CNG)\n");
#endif

    std::printf("CryptoTest: %d checks, %d failed\n", g_checks, g_failures);
    return g_failures == 0 ? 0 : 1;
}
