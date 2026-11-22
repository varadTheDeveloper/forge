#pragma once

// Internationalized domain names for the URL parser (Phase 10.5,
// PHASE10_DESIGN.md section 8): Punycode (RFC 3492) and UTS #46 ToASCII
// with the options the URL Standard's "domain to ASCII" uses when beStrict
// is false (CheckHyphens=false, CheckBidi=true, CheckJoiners=true,
// UseSTD3ASCIIRules=false, Transitional_Processing=false,
// VerifyDnsLength=false, IgnoreInvalidPunycode=false).
//
// Portable code with no JSAPI and no ICU (runtime/Ucd.h has the tables).
// Tested in runtime/UrlTest.cpp against the WPT IDNA data, fuzzed through
// runtime/fuzz/UrlFuzz.cpp.
//
// One deliberate limit: a Punycode label (to decode or to encode) longer
// than kMaxPunycodeLabel code points fails. Punycode is quadratic, and DNS
// allows 63 octets per label, so such a host cannot be resolved anyway.

#include "forge-core/Types.h"
#include "forge-core/memory/Vector.h"

namespace forge::runtime::idna
{

enum class Status
{
    Ok,
    Failure,
    OutOfMemory,
};

constexpr forge::core::Size kMaxPunycodeLabel = 1024;

/// RFC 3492 decoding of `count` ASCII characters (without the "xn--"
/// prefix), appending code points to `out`. Fails on a character that is
/// not a Punycode digit, on overflow, and on a result that is not a Unicode
/// scalar value.
[[nodiscard]]
Status PunycodeDecode(
    const char* input,
    forge::core::Size count,
    forge::core::Vector<forge::core::u32>& out) noexcept;

/// RFC 3492 encoding of `count` code points, appending ASCII to `out`.
[[nodiscard]]
Status PunycodeEncode(
    const forge::core::u32* codePoints,
    forge::core::Size count,
    forge::core::Vector<char>& out) noexcept;

/// The URL Standard's "domain to ASCII" with beStrict false, appending the
/// ASCII result to `out`. An ASCII domain is only lowercased (the ASCII fast
/// path, see Idna.cpp). Failure covers both a UTS #46 error and an empty
/// result. The forbidden domain code point check and the IPv4 check belong
/// to the host parser (runtime/Url.cpp), not here.
[[nodiscard]]
Status DomainToAscii(
    const forge::core::u32* domain,
    forge::core::Size count,
    forge::core::Vector<char>& out) noexcept;

} // namespace forge::runtime::idna
