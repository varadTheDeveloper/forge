// libFuzzer target for runtime/Url, runtime/Idna and runtime/Ucd (Phase
// 10.5, rule R24). The input is: a flags byte, then up to three parts
// separated by 0x01 (the URL, a base URL, a setter value). Each byte is one
// UTF-16 code unit, except that 0x02 followed by two bytes is the code unit
// they spell (so lone surrogates and non-Latin text are reachable).
//
//   1. Parsing never crashes; a parsed URL's href is ASCII, and parsing the
//      href again gives the same href (the serializer and the parser agree).
//   2. After any setter, the URL still serializes, and its href parses back
//      to the same href. Only the href setter may fail.
//   3. Domain to ASCII gives ASCII, and applying it to its own result gives
//      the same result.
//   4. Punycode: decoding what encoding produced gives the input back.
//   5. Forms: parsing never crashes; encoding the parsed names and values
//      and parsing again gives the same names and values.
//   6. URLPattern canonicalization (Phase 10.5.2) never crashes and gives
//      ASCII, for every kind of component.
//
// Build and run (clang, from the repository root):
//   clang++ -std=c++17 -g -O1 -fno-exceptions -fsanitize=fuzzer,address,undefined -iquote .
//       runtime/fuzz/UrlFuzz.cpp runtime/Url.cpp runtime/Idna.cpp runtime/Ucd.cpp
//       runtime/Encoding.cpp
//       forge-core/memory/DefaultAllocator.cpp forge-core/memory/detail/AllocationBackend.cpp
//       -o UrlFuzz
//   ./UrlFuzz -max_total_time=60 -dict=runtime/fuzz/url.dict runtime/fuzz/url-corpus

#include "runtime/Idna.h"
#include "runtime/Ucd.h"
#include "runtime/Url.h"

#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

using forge::core::Size;
using forge::core::u32;
using forge::core::Vector;
using namespace forge::runtime;

static void Require(bool condition)
{
    if (!condition)
    {
        abort();
    }
}

static bool Same(const url::Text& a, const url::Text& b)
{
    return a.Size() == b.Size() && (a.Size() == 0 || memcmp(a.Data(), b.Data(), a.Size()) == 0);
}

static void Widen(const url::Text& text, Vector<char16_t>& out)
{
    out.Clear();

    for (Size i = 0; i < text.Size(); ++i)
    {
        Require(static_cast<unsigned char>(text[i]) < 0x80);
        Require(!out.PushBack(static_cast<char16_t>(text[i])).HasError());
    }
}

static void Href(const url::Url& u, url::Text& out)
{
    out.Clear();
    Require(url::Get(u, url::Getter::Href, out));
}

// Invariants 1 and 2 for one parsed URL.
static void CheckUrl(url::Url& u, int setter, const Vector<char16_t>& value)
{
    url::Text href;
    Href(u, href);

    for (Size g = 0; g < url::kGetterCount; ++g)
    {
        url::Text text;
        Require(url::Get(u, static_cast<url::Getter>(g), text));

        for (Size i = 0; i < text.Size(); ++i)
        {
            Require(static_cast<unsigned char>(text[i]) < 0x80);
        }
    }

    Vector<char16_t> wide;
    Widen(href, wide);
    url::Url again;
    Require(url::Parse(wide.Data(), wide.Size(), nullptr, again) == url::Status::Ok);
    url::Text hrefAgain;
    Href(again, hrefAgain);
    Require(Same(href, hrefAgain));

    const url::Status status = url::Set(u, static_cast<url::Setter>(setter), value.Data(), value.Size());
    Require(status == url::Status::Ok || (status == url::Status::Failure && setter == 0));
    Href(u, href);
    Widen(href, wide);
    url::Url afterSet;
    Require(url::Parse(wide.Data(), wide.Size(), nullptr, afterSet) == url::Status::Ok);
    Href(afterSet, hrefAgain);
    Require(Same(href, hrefAgain));
}

static void ToCodePoints(const Vector<char16_t>& units, Vector<u32>& out)
{
    for (Size i = 0; i < units.Size(); ++i)
    {
        u32 c = units[i];

        if (c >= 0xD800 && c <= 0xDBFF && i + 1 < units.Size() && units[i + 1] >= 0xDC00 && units[i + 1] <= 0xDFFF)
        {
            c = 0x10000 + ((c - 0xD800) << 10) + (units[i + 1] - 0xDC00);
            ++i;
        }
        else if (c >= 0xD800 && c <= 0xDFFF)
        {
            c = 0xFFFD;
        }

        Require(!out.PushBack(c).HasError());
    }
}

extern "C" int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size)
{
    if (size < 1 || size > 4096)
    {
        return 0;
    }

    const int setter = data[0] % 10;
    Vector<char16_t> parts[3];
    Size part = 0;

    for (size_t i = 1; i < size; ++i)
    {
        if (data[i] == 0x01 && part < 2)
        {
            ++part;
            continue;
        }

        char16_t unit = data[i];

        if (data[i] == 0x02 && i + 2 < size)
        {
            unit = static_cast<char16_t>((data[i + 1] << 8) | data[i + 2]);
            i += 2;
        }

        Require(!parts[part].PushBack(unit).HasError());
    }

    // 1. and 2.
    url::Url base;
    const bool haveBase = url::Parse(parts[1].Data(), parts[1].Size(), nullptr, base) == url::Status::Ok;

    if (haveBase)
    {
        url::Url parsed;

        if (url::Parse(parts[0].Data(), parts[0].Size(), &base, parsed) == url::Status::Ok)
        {
            CheckUrl(parsed, setter, parts[2]);
        }

        CheckUrl(base, (setter + 1) % 10, parts[2]);
    }

    url::Url alone;

    if (url::Parse(parts[0].Data(), parts[0].Size(), nullptr, alone) == url::Status::Ok)
    {
        CheckUrl(alone, setter, parts[2]);
    }

    // 3.
    Vector<u32> codePoints;
    ToCodePoints(parts[0], codePoints);
    Vector<char> ascii;

    if (idna::DomainToAscii(codePoints.Data(), codePoints.Size(), ascii) == idna::Status::Ok)
    {
        Require(ascii.Size() > 0);
        Vector<u32> again;

        for (Size i = 0; i < ascii.Size(); ++i)
        {
            Require(static_cast<unsigned char>(ascii[i]) < 0x80);
            Require(!again.PushBack(static_cast<unsigned char>(ascii[i])).HasError());
        }

        Vector<char> twice;
        Require(idna::DomainToAscii(again.Data(), again.Size(), twice) == idna::Status::Ok);
        Require(twice.Size() == ascii.Size() && memcmp(twice.Data(), ascii.Data(), ascii.Size()) == 0);
    }

    // 4.
    Vector<char> encoded;

    if (idna::PunycodeEncode(codePoints.Data(), codePoints.Size(), encoded) == idna::Status::Ok)
    {
        Vector<u32> decoded;
        Require(idna::PunycodeDecode(encoded.Data(), encoded.Size(), decoded) == idna::Status::Ok);
        Require(decoded.Size() == codePoints.Size()
                && (decoded.Size() == 0 || memcmp(decoded.Data(), codePoints.Data(), decoded.Size() * sizeof(u32)) == 0));
    }

    // NFC is idempotent.
    Vector<u32> nfc;
    Require(ucd::ToNfc(codePoints.Data(), codePoints.Size(), nfc));
    Vector<u32> nfc2;
    Require(ucd::ToNfc(nfc.Data(), nfc.Size(), nfc2));
    Require(nfc.Size() == nfc2.Size() && (nfc.Size() == 0 || memcmp(nfc.Data(), nfc2.Data(), nfc.Size() * sizeof(u32)) == 0));

    // 5.
    Vector<char16_t> strings;
    Vector<Size> lengths;
    Require(url::FormParse(parts[2].Data(), parts[2].Size(), strings, lengths));
    Require(lengths.Size() % 2 == 0);
    url::Text serialized;
    Size offset = 0;

    for (Size i = 0; i < lengths.Size(); ++i)
    {
        if (i > 0)
        {
            Require(!serialized.PushBack(i % 2 == 1 ? '=' : '&').HasError());
        }

        Require(url::FormEncode(strings.Data() + offset, lengths[i], serialized));
        offset += lengths[i];
    }

    Vector<char16_t> wide;
    Widen(serialized, wide);
    Vector<char16_t> strings2;
    Vector<Size> lengths2;
    Require(url::FormParse(wide.Data(), wide.Size(), strings2, lengths2));

    // Even a pair with an empty name and value survives: it serializes to
    // "=", which parses back as that pair.
    Require(lengths2.Size() == lengths.Size());
    Require(strings2.Size() == strings.Size()
            && (strings.Size() == 0 || memcmp(strings.Data(), strings2.Data(), strings.Size() * sizeof(char16_t)) == 0));

    // 6.
    for (int kind = 0; kind <= static_cast<int>(url::Canonical::Hash); ++kind)
    {
        url::Text canonical;
        const url::Status status = url::Canonicalize(static_cast<url::Canonical>(kind), parts[0].Data(),
                                                     parts[0].Size(), parts[1].Data(), parts[1].Size(), canonical);
        Require(status != url::Status::OutOfMemory);

        for (Size i = 0; i < canonical.Size(); ++i)
        {
            Require(static_cast<unsigned char>(canonical[i]) < 0x80);
        }
    }

    return 0;
}
