#pragma once

// The WHATWG URL Standard for the URL and URLSearchParams web APIs (Phase
// 10.5, PHASE10_DESIGN.md section 8): the basic URL parser (with state
// overrides, for the setters), the host parser (domains through UTS #46 in
// runtime/Idna.h, IPv4, IPv6, opaque hosts), the URL serializer, origins,
// and the application/x-www-form-urlencoded parser and serializer.
//
// Portable code with no JSAPI, unit-tested in both CI test jobs against the
// WPT URL data (runtime/UrlTest.cpp) and fuzzed (runtime/fuzz/UrlFuzz.cpp).
// Input is UTF-16, as JavaScript strings are; a lone surrogate counts as
// U+FFFD (the APIs take USVString). Every string of a URL record is ASCII,
// because the parser percent-encodes everything else.
//
// No encoding other than UTF-8 is supported for queries: the URL API always
// uses UTF-8, and Forge has no documents with other encodings.

#include "forge-core/Types.h"
#include "forge-core/memory/Vector.h"

namespace forge::runtime::url
{

using Text = forge::core::Vector<char>;

enum class Status
{
    Ok,
    Failure,
    OutOfMemory,
};

/// A URL record (URL Standard section 4.1).
struct Url
{
    Text scheme;
    Text username;
    Text password;
    bool hasHost = false;
    Text host;              // serialized host ("[...]" for IPv6)
    forge::core::i32 port = -1;  // -1 is null
    bool opaquePath = false;
    Text path;              // an opaque path, or the path list serialized
                            // as "/" + segment for each segment
    bool hasQuery = false;
    Text query;
    bool hasFragment = false;
    Text fragment;
};

/// The basic URL parser with no state override: parses `input` against
/// `base` (may be null) into `out`, which must be a fresh record.
[[nodiscard]]
Status Parse(
    const char16_t* input,
    forge::core::Size count,
    const Url* base,
    Url& out) noexcept;

/// The URL API's setters (URL Standard section 6.1). Href fails for input
/// that does not parse (the API throws a TypeError); the others never fail,
/// they leave `url` unchanged for a value they cannot use. Only
/// OutOfMemory leaves `url` in an unspecified state.
enum class Setter
{
    Href,
    Protocol,
    Username,
    Password,
    Host,
    Hostname,
    Port,
    Pathname,
    Search,
    Hash,
};

[[nodiscard]]
Status Set(
    Url& url,
    Setter setter,
    const char16_t* value,
    forge::core::Size count) noexcept;

/// The URL API's getters, in this order (URL Standard section 6.1).
enum class Getter
{
    Href,
    Origin,
    Protocol,
    Username,
    Password,
    Host,
    Hostname,
    Port,
    Pathname,
    Search,
    Hash,
};

constexpr forge::core::Size kGetterCount = 11;

/// Appends the value of `getter` to `out`. False only when out of memory.
[[nodiscard]]
bool Get(
    const Url& url,
    Getter getter,
    Text& out) noexcept;

/// Sets the query directly to an already encoded string, as the
/// URLSearchParams update steps do (an empty string makes it null).
[[nodiscard]]
bool SetEncodedQuery(
    Url& url,
    const char* query,
    forge::core::Size count) noexcept;

/// The canonicalization steps of the URL Pattern Standard (Phase 10.5.2):
/// each runs the URL parser on a dummy URL, with a state override, and
/// appends the resulting component to `out`. Failure means the value cannot
/// be that component (URLPattern then throws a TypeError, or does not
/// match). An empty value is returned unchanged without parsing.
enum class Canonical
{
    Protocol,        // value + "://dummy.invalid/", then the scheme
    Username,        // the userinfo percent-encode set
    Password,
    Hostname,        // the hostname state, on "https://dummy.invalid/"
    Port,            // the port state; `protocol` (may be empty) is the scheme
    Pathname,        // the path start state, on "https://dummy.invalid/"
    OpaquePathname,  // the opaque path state
    Search,          // the query state
    Hash,            // the fragment state
};

[[nodiscard]]
Status Canonicalize(
    Canonical kind,
    const char16_t* value,
    forge::core::Size count,
    const char16_t* protocol,
    forge::core::Size protocolCount,
    Text& out) noexcept;

/// The application/x-www-form-urlencoded parser (URL Standard section 5.1)
/// on the UTF-8 encoding of `input`. The names and values are appended to
/// `out` as UTF-16, one after another (name, value, name, value...), and
/// `lengths` receives the length of each. False only when out of memory.
[[nodiscard]]
bool FormParse(
    const char16_t* input,
    forge::core::Size count,
    forge::core::Vector<char16_t>& out,
    forge::core::Vector<forge::core::Size>& lengths) noexcept;

/// The application/x-www-form-urlencoded serializer for one name or value:
/// appends the UTF-8 percent-encoding with the form set, space as "+".
[[nodiscard]]
bool FormEncode(
    const char16_t* input,
    forge::core::Size count,
    Text& out) noexcept;

} // namespace forge::runtime::url
