// Standalone test for runtime/Url, runtime/Idna and runtime/Ucd (Phase
// 10.5): the URL parser, setters and getters, IDNA and NFC, run against the
// WPT URL data vendored in tests/wpt/url/resources (decision D29: WPT data
// files are read as data; no WPT code runs). Portable: runs in the Linux
// sanitizer job and the Windows MSVC job, from the repository root.
//
// Build (g++/clang, from the repository root):
//   g++ -std=c++17 -fno-exceptions -fsanitize=address,undefined -iquote .
//       runtime/UrlTest.cpp runtime/Url.cpp runtime/Idna.cpp runtime/Ucd.cpp
//       runtime/Encoding.cpp
//       forge-core/memory/DefaultAllocator.cpp forge-core/memory/detail/AllocationBackend.cpp
//
// The WPT files are parsed by a small JSON reader below rather than
// runtime/Json, which refuses lone surrogates on purpose (the URL data has
// them).

#include "runtime/Idna.h"
#include "runtime/Ucd.h"
#include "runtime/Url.h"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <initializer_list>
#include <string>
#include <vector>

using namespace forge::core;
using namespace forge::runtime;

namespace
{

int g_failures = 0;
int g_checks = 0;
int g_skipped = 0;

void Check(bool condition, const std::string& what)
{
    ++g_checks;

    if (!condition)
    {
        if (g_failures < 50)
        {
            std::fprintf(stderr, "  check failed: %s\n", what.c_str());
        }

        ++g_failures;
    }
}

//==============================================================================
// A small JSON reader for the test data (strings become UTF-16)
//==============================================================================

struct Value
{
    enum Kind { Null, Bool, Number, String, Array, Object } kind = Null;
    std::u16string string;
    std::vector<Value> items;
    std::vector<std::u16string> keys;

    const Value* Get(const char* key) const
    {
        for (size_t i = 0; i < keys.size(); ++i)
        {
            if (keys[i].size() == std::strlen(key) && std::equal(keys[i].begin(), keys[i].end(), key))
            {
                return &items[i];
            }
        }

        return nullptr;
    }
};

class Reader
{
public:
    explicit Reader(const std::string& text) : s_(text) {}

    bool Read(Value& out)
    {
        Skip();
        return ReadValue(out);
    }

private:
    void Skip()
    {
        while (p_ < s_.size() && (s_[p_] == ' ' || s_[p_] == '\n' || s_[p_] == '\r' || s_[p_] == '\t'))
        {
            ++p_;
        }
    }

    bool ReadValue(Value& out)
    {
        Skip();

        if (p_ >= s_.size())
        {
            return false;
        }

        const char c = s_[p_];

        if (c == '"')
        {
            out.kind = Value::String;
            return ReadString(out.string);
        }

        if (c == '[' || c == '{')
        {
            const bool object = c == '{';
            out.kind = object ? Value::Object : Value::Array;
            ++p_;
            Skip();

            if (p_ < s_.size() && s_[p_] == (object ? '}' : ']'))
            {
                ++p_;
                return true;
            }

            for (;;)
            {
                if (object)
                {
                    Skip();
                    std::u16string key;

                    if (!ReadString(key))
                    {
                        return false;
                    }

                    Skip();

                    if (p_ >= s_.size() || s_[p_++] != ':')
                    {
                        return false;
                    }

                    out.keys.push_back(key);
                }

                out.items.emplace_back();

                if (!ReadValue(out.items.back()))
                {
                    return false;
                }

                Skip();

                if (p_ < s_.size() && s_[p_] == ',')
                {
                    ++p_;
                    continue;
                }

                if (p_ < s_.size() && s_[p_] == (object ? '}' : ']'))
                {
                    ++p_;
                    return true;
                }

                return false;
            }
        }

        if (s_.compare(p_, 4, "null") == 0)
        {
            p_ += 4;
            return true;
        }

        if (s_.compare(p_, 4, "true") == 0 || s_.compare(p_, 5, "false") == 0)
        {
            out.kind = Value::Bool;
            out.string = c == 't' ? u"true" : u"false";
            p_ += c == 't' ? 4 : 5;
            return true;
        }

        out.kind = Value::Number;

        while (p_ < s_.size() && std::strchr("+-0123456789.eE", s_[p_]) != nullptr)
        {
            out.string.push_back(static_cast<char16_t>(s_[p_++]));
        }

        return !out.string.empty();
    }

    bool ReadString(std::u16string& out)
    {
        if (s_[p_++] != '"')
        {
            return false;
        }

        while (p_ < s_.size())
        {
            const unsigned char c = static_cast<unsigned char>(s_[p_++]);

            if (c == '"')
            {
                return true;
            }

            if (c == '\\')
            {
                const char e = s_[p_++];

                switch (e)
                {
                case 'n': out.push_back(u'\n'); break;
                case 't': out.push_back(u'\t'); break;
                case 'r': out.push_back(u'\r'); break;
                case 'b': out.push_back(u'\b'); break;
                case 'f': out.push_back(u'\f'); break;
                case 'u':
                    out.push_back(static_cast<char16_t>(std::strtoul(s_.substr(p_, 4).c_str(), nullptr, 16)));
                    p_ += 4;
                    break;
                default: out.push_back(static_cast<char16_t>(e)); break;
                }

                continue;
            }

            // UTF-8 to UTF-16 (the files are valid UTF-8).
            unsigned long cp = c;
            int extra = 0;

            if (c >= 0xF0) { cp = c & 0x07; extra = 3; }
            else if (c >= 0xE0) { cp = c & 0x0F; extra = 2; }
            else if (c >= 0xC0) { cp = c & 0x1F; extra = 1; }

            for (int i = 0; i < extra; ++i)
            {
                cp = (cp << 6) | (static_cast<unsigned char>(s_[p_++]) & 0x3F);
            }

            if (cp >= 0x10000)
            {
                cp -= 0x10000;
                out.push_back(static_cast<char16_t>(0xD800 + (cp >> 10)));
                out.push_back(static_cast<char16_t>(0xDC00 + (cp & 0x3FF)));
            }
            else
            {
                out.push_back(static_cast<char16_t>(cp));
            }
        }

        return false;
    }

    const std::string& s_;
    size_t p_ = 0;
};

// Reads a WPT data file. The Linux job runs this test from the repository
// root, the Windows job from forge-core\.
bool ReadFile(const char* name, std::string& text)
{
    for (const char* prefix : { "", "../" })
    {
        const std::string path = std::string(prefix) + "tests/wpt/url/resources/" + name;
        FILE* file = std::fopen(path.c_str(), "rb");

        if (file == nullptr)
        {
            continue;
        }

        char chunk[65536];
        size_t n;

        while ((n = std::fread(chunk, 1, sizeof chunk, file)) > 0)
        {
            text.append(chunk, n);
        }

        std::fclose(file);
        return true;
    }

    std::fprintf(stderr, "  cannot open tests/wpt/url/resources/%s\n", name);
    ++g_failures;
    return false;
}

bool Load(const char* name, Value& out, Value::Kind kind = Value::Array)
{
    std::string text;

    if (!ReadFile(name, text))
    {
        return false;
    }

    Reader reader(text);

    if (!reader.Read(out) || out.kind != kind)
    {
        std::fprintf(stderr, "  cannot parse %s\n", name);
        ++g_failures;
        return false;
    }

    return true;
}

std::string Printable(const std::u16string& s)
{
    std::string out;

    for (char16_t c : s)
    {
        if (c >= 0x20 && c < 0x7F)
        {
            out.push_back(static_cast<char>(c));
        }
        else
        {
            char escape[8];
            std::snprintf(escape, sizeof escape, "\\u%04x", static_cast<unsigned>(c));
            out += escape;
        }
    }

    return out;
}

std::u16string Widen(const char* s)
{
    std::u16string out;

    while (*s != 0)
    {
        out.push_back(static_cast<char16_t>(static_cast<unsigned char>(*s++)));
    }

    return out;
}

std::u16string Get(const url::Url& u, url::Getter getter)
{
    url::Text text;

    if (!url::Get(u, getter, text))
    {
        std::fprintf(stderr, "out of memory\n");
        std::exit(2);
    }

    std::u16string out;

    for (Size i = 0; i < text.Size(); ++i)
    {
        out.push_back(static_cast<char16_t>(static_cast<unsigned char>(text[i])));
    }

    return out;
}

url::Status ParseUrl(const std::u16string& input, const url::Url* base, url::Url& out)
{
    return url::Parse(input.data(), input.size(), base, out);
}

const char* const kGetterNames[url::kGetterCount] = {
    "href", "origin", "protocol", "username", "password", "host", "hostname",
    "port", "pathname", "search", "hash",
};

//==============================================================================
// Known exceptions
//==============================================================================

// IdnaTestV2.json at the pinned WPT commit comes from a newer Unicode than
// the engine's (17.0.0): these inputs contain code points that are
// unassigned, so disallowed, in Unicode 17.0.0. Forge follows the engine's
// version (runtime/Ucd.h). tests/web-url-data.js skips the same inputs.
bool IsNewerUnicodeCase(const std::u16string& input)
{
    for (size_t i = 0; i + 1 < input.size(); ++i)
    {
        if (input[i] >= 0xD800 && input[i] <= 0xDBFF)
        {
            const unsigned long cp = 0x10000 + ((input[i] - 0xD800ul) << 10) + (input[i + 1] - 0xDC00ul);

            if (cp == 0x3F8CD || cp == 0x3E8AC)
            {
                return true;
            }
        }
    }

    return false;
}

//==============================================================================
// WPT data
//==============================================================================

// url/url-constructor.any.js and url/url-origin.any.js.
void TestUrlData(const char* file)
{
    Value tests;

    if (!Load(file, tests))
    {
        return;
    }

    for (const Value& t : tests.items)
    {
        if (t.kind != Value::Object)
        {
            continue;
        }

        const std::u16string& input = t.Get("input")->string;
        const Value* baseValue = t.Get("base");
        const std::string name = std::string(file) + " <" + Printable(input) + "> against <"
            + (baseValue->kind == Value::Null ? std::string("null") : Printable(baseValue->string)) + ">";

        url::Url base;
        const url::Url* basePointer = nullptr;

        if (baseValue->kind == Value::String)
        {
            const url::Status status = ParseUrl(baseValue->string, nullptr, base);

            if (status != url::Status::Ok)
            {
                Check(t.Get("failure") != nullptr, name + ": the base does not parse");
                continue;
            }

            basePointer = &base;
        }

        url::Url parsed;
        const url::Status status = ParseUrl(input, basePointer, parsed);

        if (t.Get("failure") != nullptr)
        {
            Check(status == url::Status::Failure, name + ": expected failure, got " + Printable(Get(parsed, url::Getter::Href)));
            continue;
        }

        if (status != url::Status::Ok)
        {
            Check(false, name + ": unexpected failure");
            continue;
        }

        for (Size g = 0; g < url::kGetterCount; ++g)
        {
            const Value* expected = t.Get(kGetterNames[g]);

            if (expected != nullptr)
            {
                const std::u16string got = Get(parsed, static_cast<url::Getter>(g));
                Check(got == expected->string, name + ": " + kGetterNames[g] + " is <" + Printable(got)
                      + ">, expected <" + Printable(expected->string) + ">");
            }
        }
    }
}

// url/url-setters.any.js.
void TestSettersObject(const Value& root)
{
    static const char* const kSetters[] = {
        "href", "protocol", "username", "password", "host", "hostname", "port", "pathname", "search", "hash",
    };

    for (size_t k = 0; k < root.keys.size(); ++k)
    {
        int setter = -1;

        for (int s = 0; s < 10; ++s)
        {
            if (root.keys[k] == Widen(kSetters[s]))
            {
                setter = s;
            }
        }

        if (setter < 0)
        {
            continue;  // "comment"
        }

        for (const Value& t : root.items[k].items)
        {
            const std::u16string& href = t.Get("href")->string;
            const std::u16string& value = t.Get("new_value")->string;
            const std::string name = std::string("setters ") + kSetters[setter] + " <" + Printable(href) + "> = <"
                + Printable(value) + ">";
            url::Url u;

            if (ParseUrl(href, nullptr, u) != url::Status::Ok)
            {
                Check(false, name + ": href does not parse");
                continue;
            }

            Check(url::Set(u, static_cast<url::Setter>(setter), value.data(), value.size()) == url::Status::Ok,
                  name + ": status");
            const Value* expected = t.Get("expected");

            for (Size g = 0; g < url::kGetterCount; ++g)
            {
                const Value* e = expected->Get(kGetterNames[g]);

                if (e != nullptr)
                {
                    const std::u16string got = Get(u, static_cast<url::Getter>(g));
                    Check(got == e->string, name + ": " + kGetterNames[g] + " is <" + Printable(got) + ">, expected <"
                          + Printable(e->string) + ">");
                }
            }
        }
    }
}

// url/IdnaTestV2.any.js, url/IdnaTestV2-removed.any.js and the URL part of
// url/toascii.window.js (the constructor and the host/hostname setters).
void TestIdnaData(const char* file, bool setters)
{
    Value tests;

    if (!Load(file, tests))
    {
        return;
    }

    for (const Value& t : tests.items)
    {
        if (t.kind != Value::Object)
        {
            continue;
        }

        const std::u16string& input = t.Get("input")->string;
        const Value* output = t.Get("output");
        const std::string name = std::string(file) + " ToASCII(\"" + Printable(input) + "\")";

        if (input.empty())
        {
            continue;  // WPT skips it too: it cannot go through new URL()
        }

        if (output->kind != Value::Null && IsNewerUnicodeCase(input))
        {
            ++g_skipped;
            continue;
        }

        url::Url parsed;
        const url::Status status = ParseUrl(u"https://" + input + u"/x", nullptr, parsed);

        if (output->kind == Value::Null)
        {
            Check(status == url::Status::Failure, name + ": expected failure, got " + Printable(Get(parsed, url::Getter::Href)));
        }
        else if (status != url::Status::Ok)
        {
            Check(false, name + ": unexpected failure");
        }
        else
        {
            Check(Get(parsed, url::Getter::Host) == output->string, name + ": host");
            Check(Get(parsed, url::Getter::Hostname) == output->string, name + ": hostname");
            Check(Get(parsed, url::Getter::Pathname) == u"/x", name + ": pathname");
            Check(Get(parsed, url::Getter::Href) == u"https://" + output->string + u"/x", name + ": href");
        }

        if (!setters)
        {
            continue;
        }

        for (int which = 0; which < 2; ++which)
        {
            url::Url x;

            if (ParseUrl(u"https://x/x", nullptr, x) != url::Status::Ok)
            {
                Check(false, "https://x/x parses");
                continue;
            }

            const url::Setter setter = which == 0 ? url::Setter::Host : url::Setter::Hostname;
            const url::Getter getter = which == 0 ? url::Getter::Host : url::Getter::Hostname;
            Check(url::Set(x, setter, input.data(), input.size()) == url::Status::Ok, name + ": setter status");
            const std::u16string expected = output->kind == Value::Null ? u"x" : output->string;
            Check(Get(x, getter) == expected, name + (which == 0 ? ": url.host =" : ": url.hostname =") + " gives <"
                  + Printable(Get(x, getter)) + ">");
        }
    }
}

//==============================================================================
// Forge's own checks
//==============================================================================

void TestPunycode()
{
    // RFC 3492 section 7.1 samples (A: Arabic (Egyptian), L: Japanese).
    const std::u16string arabic = u"\u0644\u064A\u0647\u0645\u0627\u0628\u062A\u0643\u0644\u0645\u0648\u0634\u0639\u0631\u0628\u064A\u061F";
    std::vector<u32> codePoints(arabic.begin(), arabic.end());
    Vector<char> encoded;
    Check(idna::PunycodeEncode(codePoints.data(), codePoints.size(), encoded) == idna::Status::Ok
          && std::string(encoded.Data(), encoded.Size()) == "egbpdaj6bu4bxfgehfvwxn", "punycode: RFC 3492 sample A");

    Vector<u32> decoded;
    const char* sample = "3B-ww4c5e180e575a65lsy2b";
    Check(idna::PunycodeDecode(sample, std::strlen(sample), decoded) == idna::Status::Ok && decoded.Size() == 8
          && decoded[0] == '3' && decoded[1] == 0x5E74 && decoded[2] == 'B' && decoded[7] == 0x751F,
          "punycode: RFC 3492 sample L decodes");

    decoded.Clear();
    Check(idna::PunycodeDecode("a!", 2, decoded) == idna::Status::Failure, "punycode: a non-digit fails");
    decoded.Clear();
    Check(idna::PunycodeDecode("99999999999", 11, decoded) == idna::Status::Failure, "punycode: overflow fails");

    // The limit (Idna.h): a label longer than kMaxPunycodeLabel fails.
    std::vector<u32> longLabel(idna::kMaxPunycodeLabel + 1, 0xE9);
    encoded.Clear();
    Check(idna::PunycodeEncode(longLabel.data(), longLabel.size(), encoded) == idna::Status::Failure,
          "punycode: the label length limit");
}

void TestNfc()
{
    // A few cases from NormalizationTest.txt (Unicode 17.0.0), which the
    // full file passes (tools/gen-unicode-tables.py documents the check).
    struct Case { std::vector<u32> input; std::vector<u32> nfc; };
    const Case cases[] = {
        { { 0x1E0A }, { 0x1E0A } },
        { { 0x0044, 0x0307 }, { 0x1E0A } },
        { { 0x1E0C, 0x0307 }, { 0x1E0C, 0x0307 } },
        { { 0x0044, 0x0307, 0x0323 }, { 0x1E0C, 0x0307 } },
        { { 0x1100, 0x1161, 0x11A8 }, { 0xAC01 } },
        { { 0xAC00, 0x11A8 }, { 0xAC01 } },
        { { 0x0061, 0x0315, 0x0300, 0x05AE, 0x0300, 0x0062 }, { 0x00E0, 0x05AE, 0x0300, 0x0315, 0x0062 } },
        { { 0x0958 }, { 0x0915, 0x093C } },          // a composition exclusion
        { { 0x2126 }, { 0x03A9 } },                  // a singleton
        { { 0x1D15E }, { 0x1D157, 0x1D165 } },
    };

    for (const Case& c : cases)
    {
        Vector<u32> out;
        bool same = ucd::ToNfc(c.input.data(), c.input.size(), out) && out.Size() == c.nfc.size();

        for (Size i = 0; same && i < out.Size(); ++i)
        {
            same = out[i] == c.nfc[i];
        }

        char name[48];
        std::snprintf(name, sizeof name, "NFC of U+%04X...", static_cast<unsigned>(c.input[0]));
        Check(same, name);
    }

    Check(std::strcmp(ucd::UnicodeVersion(), "17.0.0") == 0, "the tables are Unicode 17.0.0");
    Check(ucd::CombiningClass(0x094D) == 9, "U+094D is a virama");
    Check(ucd::GetBidiClass(0x05D0) == ucd::BidiClass::R, "U+05D0 is R");
    Check(ucd::GetJoiningType(0x0628) == ucd::JoiningType::D, "U+0628 is dual-joining");
    Check(ucd::IsMark(0x0300) && !ucd::IsMark(0x0041), "U+0300 is a mark");
}

void TestForm()
{
    Vector<char16_t> out;
    Vector<Size> lengths;
    const std::u16string input = u"a=b&c&=d&e=f=g&&+%41=%zz&%F0%9F%92%A9=%FF";
    Check(url::FormParse(input.data(), input.size(), out, lengths), "form parse runs");
    const std::u16string all(out.Data(), out.Size());
    const std::u16string expected = u"abcdef=g A%zz\U0001F4A9\uFFFD";
    Check(all == expected && lengths.Size() == 12, "form parse: names and values <" + Printable(all) + ">");

    url::Text encoded;
    const std::u16string value = u"a b+c&=\u00E9*-._~!'()";
    Check(url::FormEncode(value.data(), value.size(), encoded)
          && std::string(encoded.Data(), encoded.Size()) == "a+b%2Bc%26%3D%C3%A9*-._%7E%21%27%28%29",
          "form encode: the application/x-www-form-urlencoded set");

    url::Url u;
    Check(ParseUrl(u"https://h/p?x#f", nullptr, u) == url::Status::Ok, "parse for SetEncodedQuery");
    Check(url::SetEncodedQuery(u, "a=1", 3) && Get(u, url::Getter::Href) == u"https://h/p?a=1#f", "SetEncodedQuery");
    Check(url::SetEncodedQuery(u, "", 0) && Get(u, url::Getter::Href) == u"https://h/p#f", "SetEncodedQuery: empty is null");
}

void TestOrigins()
{
    struct Case { const char16_t* input; const char16_t* origin; };
    const Case cases[] = {
        { u"blob:https://example.com:443/uuid", u"https://example.com" },
        { u"blob:ftp://host/path", u"null" },
        { u"blob:not a url", u"null" },
        { u"file:///C:/x", u"null" },
        { u"wss://h:444/", u"wss://h:444" },
        { u"sc://h/", u"null" },
    };

    for (const Case& c : cases)
    {
        url::Url u;
        Check(ParseUrl(c.input, nullptr, u) == url::Status::Ok && Get(u, url::Getter::Origin) == c.origin,
              "origin of " + Printable(c.input));
    }
}

void TestLoneSurrogates()
{
    url::Url u;
    const std::u16string input = u"https://h/\xD800?\xDC00#\xD83D";
    Check(ParseUrl(input, nullptr, u) == url::Status::Ok
          && Get(u, url::Getter::Href) == u"https://h/%EF%BF%BD?%EF%BF%BD#%EF%BF%BD",
          "lone surrogates become U+FFFD");
}

// Phase 10.5.2: the URL Pattern Standard's canonicalization steps.
void TestCanonicalize()
{
    struct Case
    {
        url::Canonical kind;
        const char16_t* value;
        const char16_t* protocol;
        const char* expected;  // nullptr: failure
    };

    const Case cases[] = {
        { url::Canonical::Protocol, u"HTTPS", u"", "https" },
        { url::Canonical::Protocol, u"ht tp", u"", nullptr },
        { url::Canonical::Username, u"a b@c", u"", "a%20b%40c" },
        { url::Canonical::Hostname, u"EXAMPLE.com", u"", "example.com" },
        { url::Canonical::Hostname, u"b\u00FCcher", u"", "xn--bcher-kva" },
        { url::Canonical::Hostname, u"a:b", u"", nullptr },
        { url::Canonical::Port, u"80", u"http", "" },
        { url::Canonical::Port, u"80", u"", "80" },
        { url::Canonical::Port, u"8080x", u"", "8080" },
        { url::Canonical::Port, u"x", u"", nullptr },
        { url::Canonical::Port, u"100000", u"", nullptr },
        { url::Canonical::Pathname, u"a/./b/../c", u"", "a/c" },
        { url::Canonical::Pathname, u"/caf\u00E9", u"", "/caf%C3%A9" },
        { url::Canonical::OpaquePathname, u"a b", u"", "a b" },
        { url::Canonical::Search, u"a b", u"", "a%20b" },
        { url::Canonical::Hash, u"a b", u"", "a%20b" },
        { url::Canonical::Search, u"", u"", "" },
    };

    for (const Case& c : cases)
    {
        std::u16string value(c.value);
        std::u16string protocol(c.protocol);
        url::Text out;
        const url::Status status =
            url::Canonicalize(c.kind, value.data(), value.size(), protocol.data(), protocol.size(), out);
        const std::string name = "canonicalize " + Printable(value);

        if (c.expected == nullptr)
        {
            Check(status == url::Status::Failure, name + ": expected failure");
        }
        else
        {
            Check(status == url::Status::Ok && std::string(out.Data(), out.Size()) == c.expected,
                  name + ": got " + std::string(out.Data(), out.Size()));
        }
    }
}

} // namespace

int main()
{
    TestUrlData("urltestdata.json");
    TestUrlData("urltestdata-javascript-only.json");

    Value setters;

    if (Load("setters_tests.json", setters, Value::Object))
    {
        TestSettersObject(setters);
    }

    TestIdnaData("IdnaTestV2.json", false);
    TestIdnaData("IdnaTestV2-removed.json", false);
    TestIdnaData("toascii.json", true);
    TestPunycode();
    TestNfc();
    TestForm();
    TestOrigins();
    TestLoneSurrogates();
    TestCanonicalize();

    std::printf("UrlTest: %d checks, %d failed, %d skipped (newer Unicode)\n", g_checks, g_failures, g_skipped);
    return g_failures == 0 ? 0 : 1;
}
