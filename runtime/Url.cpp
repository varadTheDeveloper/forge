#include "runtime/Url.h"

#include "runtime/Encoding.h"
#include "runtime/Idna.h"

namespace forge::runtime::url
{

using forge::core::i32;
using forge::core::Offset;
using forge::core::Size;
using forge::core::u8;
using forge::core::u16;
using forge::core::u32;
using forge::core::u64;
using forge::core::Vector;

namespace
{

constexpr u32 kEof = 0xFFFFFFFFu;

//==============================================================================
// Text helpers. Each returns false only when out of memory.
//==============================================================================

bool Append(Text& to, char c) noexcept
{
    return !to.PushBack(c).HasError();
}

bool Append(Text& to, const char* text, Size count) noexcept
{
    if (to.Reserve(to.Size() + count).HasError())
    {
        return false;
    }

    for (Size i = 0; i < count; ++i)
    {
        to.PushBack(text[i]).Ignore();
    }

    return true;
}

bool Append(Text& to, const char* text) noexcept
{
    Size count = 0;

    while (text[count] != 0)
    {
        ++count;
    }

    return Append(to, text, count);
}

bool Append(Text& to, const Text& from) noexcept
{
    return Append(to, from.Data(), from.Size());
}

bool Assign(Text& to, const Text& from) noexcept
{
    to.Clear();
    return Append(to, from);
}

bool AppendDecimal(Text& to, u32 value) noexcept
{
    char digits[10];
    Size count = 0;

    do
    {
        digits[count++] = static_cast<char>('0' + value % 10);
        value /= 10;
    } while (value != 0);

    while (count > 0)
    {
        if (!Append(to, digits[--count]))
        {
            return false;
        }
    }

    return true;
}

bool Equals(const Text& text, const char* literal) noexcept
{
    Size i = 0;

    for (; literal[i] != 0; ++i)
    {
        if (i >= text.Size() || text[i] != literal[i])
        {
            return false;
        }
    }

    return i == text.Size();
}

bool Equals(const Text& a, const Text& b) noexcept
{
    if (a.Size() != b.Size())
    {
        return false;
    }

    for (Size i = 0; i < a.Size(); ++i)
    {
        if (a[i] != b[i])
        {
            return false;
        }
    }

    return true;
}

//==============================================================================
// Code points and percent-encoding
//==============================================================================

bool IsAsciiAlpha(u32 c) noexcept
{
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

bool IsAsciiDigit(u32 c) noexcept
{
    return c >= '0' && c <= '9';
}

bool IsAsciiHexDigit(u32 c) noexcept
{
    return IsAsciiDigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

u32 HexValue(u32 c) noexcept
{
    if (IsAsciiDigit(c))
    {
        return c - '0';
    }

    return (c | 0x20) - 'a' + 10;
}

u32 AsciiLower(u32 c) noexcept
{
    return c >= 'A' && c <= 'Z' ? c + 0x20 : c;
}

// UTF-16 to code points; a lone surrogate becomes U+FFFD.
bool ToCodePoints(const char16_t* units, Size count, Vector<u32>& out) noexcept
{
    if (out.Reserve(out.Size() + count).HasError())
    {
        return false;
    }

    for (Size i = 0; i < count; ++i)
    {
        u32 c = units[i];

        if (c >= 0xD800 && c <= 0xDBFF && i + 1 < count && units[i + 1] >= 0xDC00 && units[i + 1] <= 0xDFFF)
        {
            c = 0x10000 + ((c - 0xD800) << 10) + (units[i + 1] - 0xDC00);
            ++i;
        }
        else if (c >= 0xD800 && c <= 0xDFFF)
        {
            c = 0xFFFD;
        }

        out.PushBack(c).Ignore();
    }

    return true;
}

Size EncodeUtf8(u32 c, u8 bytes[4]) noexcept
{
    if (c < 0x80)
    {
        bytes[0] = static_cast<u8>(c);
        return 1;
    }

    if (c < 0x800)
    {
        bytes[0] = static_cast<u8>(0xC0 | (c >> 6));
        bytes[1] = static_cast<u8>(0x80 | (c & 0x3F));
        return 2;
    }

    if (c < 0x10000)
    {
        bytes[0] = static_cast<u8>(0xE0 | (c >> 12));
        bytes[1] = static_cast<u8>(0x80 | ((c >> 6) & 0x3F));
        bytes[2] = static_cast<u8>(0x80 | (c & 0x3F));
        return 3;
    }

    bytes[0] = static_cast<u8>(0xF0 | (c >> 18));
    bytes[1] = static_cast<u8>(0x80 | ((c >> 12) & 0x3F));
    bytes[2] = static_cast<u8>(0x80 | ((c >> 6) & 0x3F));
    bytes[3] = static_cast<u8>(0x80 | (c & 0x3F));
    return 4;
}

// The percent-encode sets of URL Standard section 1.3, each a superset of
// the previous one except kSpecialQuery and kFragment.
enum class EncodeSet
{
    C0Control,
    Fragment,
    Query,
    SpecialQuery,
    Path,
    Userinfo,
    Component,
    Form,
};

bool InSet(u8 byte, EncodeSet set) noexcept
{
    if (byte < 0x20 || byte > 0x7E)
    {
        return true;
    }

    switch (set)
    {
    case EncodeSet::C0Control:
        return false;
    case EncodeSet::Fragment:
        return byte == ' ' || byte == '"' || byte == '<' || byte == '>' || byte == '`';
    case EncodeSet::SpecialQuery:
        if (byte == '\'')
        {
            return true;
        }
        [[fallthrough]];
    case EncodeSet::Query:
        return byte == ' ' || byte == '"' || byte == '#' || byte == '<' || byte == '>';
    default:
        break;
    }

    // Path and the sets built on it.
    if (InSet(byte, EncodeSet::Query) || byte == '?' || byte == '^' || byte == '`' || byte == '{'
        || byte == '}')
    {
        return true;
    }

    if (set == EncodeSet::Path)
    {
        return false;
    }

    if (byte == '/' || byte == ':' || byte == ';' || byte == '=' || byte == '@'
        || (byte >= '[' && byte <= ']') || byte == '|')
    {
        return true;
    }

    if (set == EncodeSet::Userinfo)
    {
        return false;
    }

    if ((byte >= '$' && byte <= '&') || byte == '+' || byte == ',')
    {
        return true;
    }

    if (set == EncodeSet::Component)
    {
        return false;
    }

    return byte == '!' || (byte >= '\'' && byte <= ')') || byte == '~';
}

bool PercentEncodeByte(u8 byte, EncodeSet set, bool spaceAsPlus, Text& out) noexcept
{
    static const char kHex[] = "0123456789ABCDEF";

    if (spaceAsPlus && byte == ' ')
    {
        return Append(out, '+');
    }

    if (!InSet(byte, set))
    {
        return Append(out, static_cast<char>(byte));
    }

    const char escaped[3] = { '%', kHex[byte >> 4], kHex[byte & 0xF] };
    return Append(out, escaped, 3);
}

// UTF-8 percent-encode a code point.
bool PercentEncode(u32 c, EncodeSet set, Text& out, bool spaceAsPlus = false) noexcept
{
    u8 bytes[4];
    const Size count = EncodeUtf8(c, bytes);

    for (Size i = 0; i < count; ++i)
    {
        if (!PercentEncodeByte(bytes[i], set, spaceAsPlus, out))
        {
            return false;
        }
    }

    return true;
}

// Percent-decode the UTF-8 encoding of `codePoints` (section 1.3), then
// UTF-8 decode without BOM, with replacement (section 1.2 of Encoding).
bool PercentDecodeToCodePoints(const u32* codePoints, Size count, Vector<u32>& out) noexcept
{
    Vector<u8> bytes;

    for (Size i = 0; i < count; ++i)
    {
        u8 encoded[4];
        const Size length = EncodeUtf8(codePoints[i], encoded);

        for (Size j = 0; j < length; ++j)
        {
            if (bytes.PushBack(encoded[j]).HasError())
            {
                return false;
            }
        }
    }

    Vector<u8> decoded;

    for (Size i = 0; i < bytes.Size(); ++i)
    {
        u8 byte = bytes[i];

        if (byte == '%' && i + 2 < bytes.Size() && IsAsciiHexDigit(bytes[i + 1]) && IsAsciiHexDigit(bytes[i + 2]))
        {
            byte = static_cast<u8>(HexValue(bytes[i + 1]) * 16 + HexValue(bytes[i + 2]));
            i += 2;
        }

        if (decoded.PushBack(byte).HasError())
        {
            return false;
        }
    }

    Vector<char16_t> units;
    Size consumed = 0;

    if (encoding::DecodeUtf8(decoded.Data(), decoded.Size(), false, true, units, consumed)
        != encoding::Status::Ok)
    {
        return false;
    }

    return ToCodePoints(units.Data(), units.Size(), out);
}

//==============================================================================
// Schemes, paths and Windows drive letters
//==============================================================================

// The default port of a special scheme, -1 for "file" and for a scheme
// that is not special (-2).
i32 SpecialPort(const Text& scheme) noexcept
{
    if (Equals(scheme, "http") || Equals(scheme, "ws"))
    {
        return 80;
    }

    if (Equals(scheme, "https") || Equals(scheme, "wss"))
    {
        return 443;
    }

    if (Equals(scheme, "ftp"))
    {
        return 21;
    }

    if (Equals(scheme, "file"))
    {
        return -1;
    }

    return -2;
}

bool IsSpecial(const Text& scheme) noexcept
{
    return SpecialPort(scheme) != -2;
}

bool IncludesCredentials(const Url& url) noexcept
{
    return url.username.Size() > 0 || url.password.Size() > 0;
}

bool CannotHaveCredentialsOrPort(const Url& url) noexcept
{
    return !url.hasHost || url.host.Size() == 0 || Equals(url.scheme, "file");
}

bool IsWindowsDriveLetter(const u32* c, Size count, bool normalized) noexcept
{
    return count == 2 && IsAsciiAlpha(c[0]) && (c[1] == ':' || (!normalized && c[1] == '|'));
}

bool StartsWithWindowsDriveLetter(const u32* c, Size count) noexcept
{
    return count >= 2 && IsWindowsDriveLetter(c, 2, false)
        && (count == 2 || c[2] == '/' || c[2] == '\\' || c[2] == '?' || c[2] == '#');
}

Size PathSegmentCount(const Text& path) noexcept
{
    Size count = 0;

    for (Size i = 0; i < path.Size(); ++i)
    {
        count += path[i] == '/' ? 1 : 0;
    }

    return count;
}

// The first segment of a serialized path list.
void FirstSegment(const Text& path, Size& start, Size& length) noexcept
{
    start = path.Size() > 0 ? 1 : 0;
    length = 0;

    while (start + length < path.Size() && path[start + length] != '/')
    {
        ++length;
    }
}

bool FirstSegmentIsNormalizedDriveLetter(const Text& path) noexcept
{
    Size start;
    Size length;
    FirstSegment(path, start, length);
    return path.Size() > 0 && length == 2 && IsAsciiAlpha(static_cast<u8>(path[start])) && path[start + 1] == ':';
}

void ShortenPath(Url& url) noexcept
{
    if (Equals(url.scheme, "file") && PathSegmentCount(url.path) == 1 && FirstSegmentIsNormalizedDriveLetter(url.path))
    {
        return;
    }

    while (url.path.Size() > 0)
    {
        const char last = url.path[url.path.Size() - 1];
        url.path.PopBack();

        if (last == '/')
        {
            break;
        }
    }
}

bool IsSingleDot(const Text& s) noexcept
{
    return Equals(s, ".") || (s.Size() == 3 && s[0] == '%' && s[1] == '2' && (s[2] | 0x20) == 'e');
}

bool IsDoubleDot(const Text& s) noexcept
{
    auto dot = [&](Size& i) {
        if (i < s.Size() && s[i] == '.')
        {
            ++i;
            return true;
        }

        if (i + 2 < s.Size() && s[i] == '%' && s[i + 1] == '2' && (s[i + 2] | 0x20) == 'e')
        {
            i += 3;
            return true;
        }

        return false;
    };

    Size i = 0;
    return dot(i) && dot(i) && i == s.Size();
}

//==============================================================================
// Hosts (URL Standard section 3)
//==============================================================================

bool IsForbiddenHost(u32 c) noexcept
{
    switch (c)
    {
    case 0x00: case 0x09: case 0x0A: case 0x0D: case ' ': case '#': case '/': case ':':
    case '<': case '>': case '?': case '@': case '[': case '\\': case ']': case '^': case '|':
        return true;
    default:
        return false;
    }
}

bool IsForbiddenDomain(u32 c) noexcept
{
    return IsForbiddenHost(c) || c <= 0x1F || c == '%' || c == 0x7F;
}

// The IPv4 number parser: Failure, or Ok with `value` (capped above 2^32
// so that "too big" stays too big).
Status ParseIpv4Number(const char* s, Size count, u64& value) noexcept
{
    if (count == 0)
    {
        return Status::Failure;
    }

    u32 radix = 10;

    if (count >= 2 && s[0] == '0' && (s[1] == 'x' || s[1] == 'X'))
    {
        s += 2;
        count -= 2;
        radix = 16;
    }
    else if (count >= 2 && s[0] == '0')
    {
        s += 1;
        count -= 1;
        radix = 8;
    }

    value = 0;

    for (Size i = 0; i < count; ++i)
    {
        const u32 c = static_cast<u8>(s[i]);
        u32 digit;

        if (radix == 16 && IsAsciiHexDigit(c))
        {
            digit = HexValue(c);
        }
        else if (IsAsciiDigit(c) && c - '0' < radix)
        {
            digit = c - '0';
        }
        else
        {
            return Status::Failure;
        }

        value = value * radix + digit;

        if (value > (u64{ 1 } << 33))
        {
            value = u64{ 1 } << 33;
        }
    }

    return Status::Ok;
}

bool EndsInANumber(const Text& s) noexcept
{
    // A trailing empty part is dropped.
    Size end = s.Size();

    if (end > 0 && s[end - 1] == '.')
    {
        --end;
    }

    Size start = end;

    while (start > 0 && s[start - 1] != '.')
    {
        --start;
    }

    if (start == end)
    {
        return false;
    }

    bool digits = true;

    for (Size i = start; i < end; ++i)
    {
        digits = digits && IsAsciiDigit(static_cast<u8>(s[i]));
    }

    u64 ignored;
    return digits || ParseIpv4Number(s.Data() + start, end - start, ignored) == Status::Ok;
}

Status ParseIpv4(const Text& s, Text& out) noexcept
{
    // A trailing empty part is dropped (there is always another part).
    Size end = s.Size();

    if (end > 0 && s[end - 1] == '.')
    {
        --end;
    }

    u64 numbers[4];
    Size count = 0;
    Size start = 0;

    for (Size i = 0; i <= end; ++i)
    {
        if (i < end && s[i] != '.')
        {
            continue;
        }

        if (count == 4)
        {
            return Status::Failure;
        }

        if (ParseIpv4Number(s.Data() + start, i - start, numbers[count]) != Status::Ok)
        {
            return Status::Failure;
        }

        ++count;
        start = i + 1;
    }

    for (Size i = 0; i + 1 < count; ++i)
    {
        if (numbers[i] > 255)
        {
            return Status::Failure;
        }
    }

    if (numbers[count - 1] >= (u64{ 1 } << (8 * (5 - count))))
    {
        return Status::Failure;
    }

    u64 address = numbers[count - 1];

    for (Size i = 0; i + 1 < count; ++i)
    {
        address += numbers[i] << (8 * (3 - i));
    }

    for (int shift = 24; shift >= 0; shift -= 8)
    {
        if (!AppendDecimal(out, static_cast<u32>((address >> shift) & 0xFF))
            || (shift > 0 && !Append(out, '.')))
        {
            return Status::OutOfMemory;
        }
    }

    return Status::Ok;
}

Status ParseIpv6(const u32* in, Size count, Text& out) noexcept
{
    u16 address[8] = {};
    Size pieceIndex = 0;
    Size compress = 8;  // null
    Size p = 0;
    auto at = [&](Size i) { return i < count ? in[i] : kEof; };

    if (at(p) == ':')
    {
        if (at(p + 1) != ':')
        {
            return Status::Failure;
        }

        p += 2;
        ++pieceIndex;
        compress = pieceIndex;
    }

    while (at(p) != kEof)
    {
        if (pieceIndex == 8)
        {
            return Status::Failure;
        }

        if (at(p) == ':')
        {
            if (compress != 8)
            {
                return Status::Failure;
            }

            ++p;
            ++pieceIndex;
            compress = pieceIndex;
            continue;
        }

        u32 value = 0;
        Size length = 0;

        while (length < 4 && IsAsciiHexDigit(at(p)))
        {
            value = value * 16 + HexValue(at(p));
            ++p;
            ++length;
        }

        if (at(p) == '.')
        {
            if (length == 0)
            {
                return Status::Failure;
            }

            p -= length;

            if (pieceIndex > 6)
            {
                return Status::Failure;
            }

            Size numbersSeen = 0;

            while (at(p) != kEof)
            {
                i32 piece = -1;

                if (numbersSeen > 0)
                {
                    if (at(p) == '.' && numbersSeen < 4)
                    {
                        ++p;
                    }
                    else
                    {
                        return Status::Failure;
                    }
                }

                if (!IsAsciiDigit(at(p)))
                {
                    return Status::Failure;
                }

                while (IsAsciiDigit(at(p)))
                {
                    const i32 number = static_cast<i32>(at(p) - '0');

                    if (piece == -1)
                    {
                        piece = number;
                    }
                    else if (piece == 0)
                    {
                        return Status::Failure;
                    }
                    else
                    {
                        piece = piece * 10 + number;
                    }

                    if (piece > 255)
                    {
                        return Status::Failure;
                    }

                    ++p;
                }

                address[pieceIndex] = static_cast<u16>(address[pieceIndex] * 0x100 + piece);
                ++numbersSeen;

                if (numbersSeen == 2 || numbersSeen == 4)
                {
                    ++pieceIndex;
                }
            }

            if (numbersSeen != 4)
            {
                return Status::Failure;
            }

            break;
        }

        if (at(p) == ':')
        {
            ++p;

            if (at(p) == kEof)
            {
                return Status::Failure;
            }
        }
        else if (at(p) != kEof)
        {
            return Status::Failure;
        }

        address[pieceIndex] = static_cast<u16>(value);
        ++pieceIndex;
    }

    if (compress != 8)
    {
        Size swaps = pieceIndex - compress;
        pieceIndex = 7;

        while (pieceIndex != 0 && swaps > 0)
        {
            const u16 swap = address[pieceIndex];
            address[pieceIndex] = address[compress + swaps - 1];
            address[compress + swaps - 1] = swap;
            --pieceIndex;
            --swaps;
        }
    }
    else if (pieceIndex != 8)
    {
        return Status::Failure;
    }

    // The IPv6 serializer: compress the first longest run of two or more
    // zero pieces.
    Size best = 8;
    Size bestLength = 1;

    for (Size i = 0; i < 8;)
    {
        Size run = 0;

        while (i + run < 8 && address[i + run] == 0)
        {
            ++run;
        }

        if (run > bestLength)
        {
            best = i;
            bestLength = run;
        }

        i += run > 0 ? run : 1;
    }

    static const char kHex[] = "0123456789abcdef";

    if (!Append(out, '['))
    {
        return Status::OutOfMemory;
    }

    for (Size i = 0; i < 8; ++i)
    {
        if (i == best)
        {
            if (!Append(out, i == 0 ? "::" : ":"))
            {
                return Status::OutOfMemory;
            }

            i += bestLength - 1;
            continue;
        }

        bool started = false;

        for (int shift = 12; shift >= 0; shift -= 4)
        {
            const u32 digit = (address[i] >> shift) & 0xF;

            if (digit != 0 || started || shift == 0)
            {
                started = true;

                if (!Append(out, kHex[digit]))
                {
                    return Status::OutOfMemory;
                }
            }
        }

        if (i != 7 && !Append(out, ':'))
        {
            return Status::OutOfMemory;
        }
    }

    return Append(out, ']') ? Status::Ok : Status::OutOfMemory;
}

// The host parser: appends the serialized host to `out`.
Status ParseHost(const u32* in, Size count, bool isOpaque, Text& out) noexcept
{
    if (count > 0 && in[0] == '[')
    {
        if (in[count - 1] != ']')
        {
            return Status::Failure;
        }

        return ParseIpv6(in + 1, count - 2, out);
    }

    if (isOpaque)
    {
        for (Size i = 0; i < count; ++i)
        {
            if (IsForbiddenHost(in[i]))
            {
                return Status::Failure;
            }
        }

        for (Size i = 0; i < count; ++i)
        {
            if (!PercentEncode(in[i], EncodeSet::C0Control, out))
            {
                return Status::OutOfMemory;
            }
        }

        return Status::Ok;
    }

    Vector<u32> domain;

    if (!PercentDecodeToCodePoints(in, count, domain))
    {
        return Status::OutOfMemory;
    }

    Text ascii;
    const idna::Status status = idna::DomainToAscii(domain.Data(), domain.Size(), ascii);

    if (status != idna::Status::Ok)
    {
        return status == idna::Status::OutOfMemory ? Status::OutOfMemory : Status::Failure;
    }

    for (Size i = 0; i < ascii.Size(); ++i)
    {
        if (IsForbiddenDomain(static_cast<u8>(ascii[i])))
        {
            return Status::Failure;
        }
    }

    if (EndsInANumber(ascii))
    {
        return ParseIpv4(ascii, out);
    }

    return Append(out, ascii) ? Status::Ok : Status::OutOfMemory;
}

//==============================================================================
// The basic URL parser (URL Standard section 4.4)
//==============================================================================

enum class State
{
    None,
    SchemeStart,
    Scheme,
    NoScheme,
    SpecialRelativeOrAuthority,
    PathOrAuthority,
    Relative,
    RelativeSlash,
    SpecialAuthoritySlashes,
    SpecialAuthorityIgnoreSlashes,
    Authority,
    Host,
    Hostname,
    Port,
    File,
    FileSlash,
    FileHost,
    PathStart,
    Path,
    OpaquePath,
    Query,
    Fragment,
};

class Parser
{
public:

    Parser(const u32* input, Size count, const Url* base, Url& url, State stateOverride) noexcept
        : in_(input), count_(static_cast<Offset>(count)), base_(base), url_(url), override_(stateOverride)
    {
    }

    Status Run() noexcept;

private:

    u32 At(Offset i) const noexcept
    {
        return i >= 0 && i < count_ ? in_[i] : kEof;
    }

    u32 C() const noexcept
    {
        return At(pointer_);
    }

    // "remaining starts with": the code points after the current one.
    bool RemainingStartsWith(u32 c) const noexcept
    {
        return At(pointer_ + 1) == c;
    }

    bool Special() const noexcept
    {
        return IsSpecial(url_.scheme);
    }

    bool Ok(bool appended) noexcept
    {
        oom_ = oom_ || !appended;
        return appended;
    }

    bool CopyFromBase(bool credentials, bool host, bool path, bool query) noexcept;

    Status Step(u32 c) noexcept;

    const u32* in_;
    Offset count_;
    const Url* base_;
    Url& url_;
    State override_;
    State state_ = State::None;
    Offset pointer_ = 0;
    Vector<u32> buffer_;
    Text pathBuffer_;
    bool atSignSeen_ = false;
    bool insideBrackets_ = false;
    bool passwordTokenSeen_ = false;
    bool oom_ = false;
    bool done_ = false;  // a state override's "return"
};

bool Parser::CopyFromBase(bool credentials, bool host, bool path, bool query) noexcept
{
    if (credentials)
    {
        Ok(Assign(url_.username, base_->username));
        Ok(Assign(url_.password, base_->password));
    }

    if (host)
    {
        url_.hasHost = base_->hasHost;
        Ok(Assign(url_.host, base_->host));
        url_.port = base_->port;
    }

    if (path)
    {
        Ok(Assign(url_.path, base_->path));
    }

    if (query)
    {
        url_.hasQuery = base_->hasQuery;
        Ok(Assign(url_.query, base_->query));
    }

    return !oom_;
}

Status Parser::Run() noexcept
{
    state_ = override_ != State::None ? override_ : State::SchemeStart;

    for (;; ++pointer_)
    {
        const u32 c = C();
        const Status status = Step(c);

        if (oom_)
        {
            return Status::OutOfMemory;
        }

        if (status != Status::Ok || done_)
        {
            return status;
        }

        if (pointer_ >= count_)
        {
            break;
        }
    }

    return Status::Ok;
}

Status Parser::Step(u32 c) noexcept
{
    const bool hasOverride = override_ != State::None;

    switch (state_)
    {
    case State::SchemeStart:
        if (IsAsciiAlpha(c))
        {
            Ok(!buffer_.PushBack(AsciiLower(c)).HasError());
            state_ = State::Scheme;
        }
        else if (!hasOverride)
        {
            state_ = State::NoScheme;
            --pointer_;
        }
        else
        {
            return Status::Failure;
        }

        return Status::Ok;

    case State::Scheme:
        if (IsAsciiAlpha(c) || IsAsciiDigit(c) || c == '+' || c == '-' || c == '.')
        {
            Ok(!buffer_.PushBack(AsciiLower(c)).HasError());
            return Status::Ok;
        }

        if (c == ':')
        {
            Text scheme;

            for (Size i = 0; i < buffer_.Size(); ++i)
            {
                Ok(Append(scheme, static_cast<char>(buffer_[i])));
            }

            if (hasOverride)
            {
                const bool urlSpecial = Special();
                const bool bufferSpecial = IsSpecial(scheme);

                if (urlSpecial != bufferSpecial
                    || ((IncludesCredentials(url_) || url_.port != -1) && Equals(scheme, "file"))
                    || (Equals(url_.scheme, "file") && url_.hasHost && url_.host.Size() == 0))
                {
                    done_ = true;
                    return Status::Ok;
                }
            }

            url_.scheme.Swap(scheme);

            if (hasOverride)
            {
                if (url_.port == SpecialPort(url_.scheme))
                {
                    url_.port = -1;
                }

                done_ = true;
                return Status::Ok;
            }

            buffer_.Clear();

            if (Equals(url_.scheme, "file"))
            {
                state_ = State::File;
            }
            else if (Special() && base_ != nullptr && Equals(base_->scheme, url_.scheme))
            {
                state_ = State::SpecialRelativeOrAuthority;
            }
            else if (Special())
            {
                state_ = State::SpecialAuthoritySlashes;
            }
            else if (RemainingStartsWith('/'))
            {
                state_ = State::PathOrAuthority;
                ++pointer_;
            }
            else
            {
                url_.opaquePath = true;
                url_.path.Clear();
                state_ = State::OpaquePath;
            }

            return Status::Ok;
        }

        if (!hasOverride)
        {
            buffer_.Clear();
            state_ = State::NoScheme;
            pointer_ = -1;
            return Status::Ok;
        }

        return Status::Failure;

    case State::NoScheme:
        if (base_ == nullptr || (base_->opaquePath && c != '#'))
        {
            return Status::Failure;
        }

        if (base_->opaquePath && c == '#')
        {
            Ok(Assign(url_.scheme, base_->scheme));
            url_.opaquePath = true;
            CopyFromBase(false, false, true, true);
            url_.hasFragment = true;
            url_.fragment.Clear();
            state_ = State::Fragment;
        }
        else if (!Equals(base_->scheme, "file"))
        {
            state_ = State::Relative;
            --pointer_;
        }
        else
        {
            state_ = State::File;
            --pointer_;
        }

        return Status::Ok;

    case State::SpecialRelativeOrAuthority:
        if (c == '/' && RemainingStartsWith('/'))
        {
            state_ = State::SpecialAuthorityIgnoreSlashes;
            ++pointer_;
        }
        else
        {
            state_ = State::Relative;
            --pointer_;
        }

        return Status::Ok;

    case State::PathOrAuthority:
        if (c == '/')
        {
            state_ = State::Authority;
        }
        else
        {
            state_ = State::Path;
            --pointer_;
        }

        return Status::Ok;

    case State::Relative:
        Ok(Assign(url_.scheme, base_->scheme));

        if (c == '/' || (Special() && c == '\\'))
        {
            state_ = State::RelativeSlash;
            return Status::Ok;
        }

        CopyFromBase(true, true, true, true);

        if (c == '?')
        {
            url_.hasQuery = true;
            url_.query.Clear();
            state_ = State::Query;
        }
        else if (c == '#')
        {
            url_.hasFragment = true;
            url_.fragment.Clear();
            state_ = State::Fragment;
        }
        else if (c != kEof)
        {
            url_.hasQuery = false;
            url_.query.Clear();
            ShortenPath(url_);
            state_ = State::Path;
            --pointer_;
        }

        return Status::Ok;

    case State::RelativeSlash:
        if (Special() && (c == '/' || c == '\\'))
        {
            state_ = State::SpecialAuthorityIgnoreSlashes;
        }
        else if (c == '/')
        {
            state_ = State::Authority;
        }
        else
        {
            CopyFromBase(true, true, false, false);
            state_ = State::Path;
            --pointer_;
        }

        return Status::Ok;

    case State::SpecialAuthoritySlashes:
        state_ = State::SpecialAuthorityIgnoreSlashes;

        if (c == '/' && RemainingStartsWith('/'))
        {
            ++pointer_;
        }
        else
        {
            --pointer_;
        }

        return Status::Ok;

    case State::SpecialAuthorityIgnoreSlashes:
        if (c != '/' && c != '\\')
        {
            state_ = State::Authority;
            --pointer_;
        }

        return Status::Ok;

    case State::Authority:
        if (c == '@')
        {
            if (atSignSeen_)
            {
                Vector<u32> prefixed;
                Ok(!prefixed.PushBack('%').HasError() && !prefixed.PushBack('4').HasError()
                   && !prefixed.PushBack('0').HasError());

                for (Size i = 0; i < buffer_.Size(); ++i)
                {
                    Ok(!prefixed.PushBack(buffer_[i]).HasError());
                }

                buffer_.Swap(prefixed);
            }

            atSignSeen_ = true;

            for (Size i = 0; i < buffer_.Size(); ++i)
            {
                if (buffer_[i] == ':' && !passwordTokenSeen_)
                {
                    passwordTokenSeen_ = true;
                    continue;
                }

                Ok(PercentEncode(buffer_[i], EncodeSet::Userinfo,
                                 passwordTokenSeen_ ? url_.password : url_.username));
            }

            buffer_.Clear();
            return Status::Ok;
        }

        if (c == kEof || c == '/' || c == '?' || c == '#' || (Special() && c == '\\'))
        {
            if (atSignSeen_ && buffer_.Size() == 0)
            {
                return Status::Failure;
            }

            pointer_ -= static_cast<Offset>(buffer_.Size()) + 1;
            buffer_.Clear();
            state_ = State::Host;
            return Status::Ok;
        }

        Ok(!buffer_.PushBack(c).HasError());
        return Status::Ok;

    case State::Host:
    case State::Hostname:
        if (hasOverride && Equals(url_.scheme, "file"))
        {
            --pointer_;
            state_ = State::FileHost;
            return Status::Ok;
        }

        if (c == ':' && !insideBrackets_)
        {
            if (buffer_.Size() == 0 || override_ == State::Hostname)
            {
                return Status::Failure;
            }

            Text host;
            const Status status = ParseHost(buffer_.Data(), buffer_.Size(), !Special(), host);

            if (status != Status::Ok)
            {
                return status;
            }

            url_.hasHost = true;
            url_.host.Swap(host);
            buffer_.Clear();
            state_ = State::Port;
            return Status::Ok;
        }

        if (c == kEof || c == '/' || c == '?' || c == '#' || (Special() && c == '\\'))
        {
            --pointer_;

            if (Special() && buffer_.Size() == 0)
            {
                return Status::Failure;
            }

            if (hasOverride && buffer_.Size() == 0 && (IncludesCredentials(url_) || url_.port != -1))
            {
                return Status::Failure;
            }

            Text host;
            const Status status = ParseHost(buffer_.Data(), buffer_.Size(), !Special(), host);

            if (status != Status::Ok)
            {
                return status;
            }

            url_.hasHost = true;
            url_.host.Swap(host);
            buffer_.Clear();
            state_ = State::PathStart;

            if (hasOverride)
            {
                done_ = true;
            }

            return Status::Ok;
        }

        if (c == '[')
        {
            insideBrackets_ = true;
        }
        else if (c == ']')
        {
            insideBrackets_ = false;
        }

        Ok(!buffer_.PushBack(c).HasError());
        return Status::Ok;

    case State::Port:
        if (IsAsciiDigit(c))
        {
            Ok(!buffer_.PushBack(c).HasError());
            return Status::Ok;
        }

        if (c == kEof || c == '/' || c == '?' || c == '#' || (Special() && c == '\\') || hasOverride)
        {
            if (buffer_.Size() != 0)
            {
                u32 port = 0;

                for (Size i = 0; i < buffer_.Size(); ++i)
                {
                    port = port * 10 + (buffer_[i] - '0');

                    if (port > 65535)
                    {
                        return Status::Failure;
                    }
                }

                url_.port = static_cast<i32>(port) == SpecialPort(url_.scheme) ? -1 : static_cast<i32>(port);
                buffer_.Clear();

                if (hasOverride)
                {
                    done_ = true;
                    return Status::Ok;
                }
            }

            if (hasOverride)
            {
                return Status::Failure;
            }

            state_ = State::PathStart;
            --pointer_;
            return Status::Ok;
        }

        return Status::Failure;

    case State::File:
        url_.scheme.Clear();
        Ok(Append(url_.scheme, "file"));
        url_.hasHost = true;
        url_.host.Clear();

        if (c == '/' || c == '\\')
        {
            state_ = State::FileSlash;
        }
        else if (base_ != nullptr && Equals(base_->scheme, "file"))
        {
            url_.hasHost = base_->hasHost;
            Ok(Assign(url_.host, base_->host));
            CopyFromBase(false, false, true, true);

            if (c == '?')
            {
                url_.hasQuery = true;
                url_.query.Clear();
                state_ = State::Query;
            }
            else if (c == '#')
            {
                url_.hasFragment = true;
                url_.fragment.Clear();
                state_ = State::Fragment;
            }
            else if (c != kEof)
            {
                url_.hasQuery = false;
                url_.query.Clear();

                if (!StartsWithWindowsDriveLetter(in_ + pointer_, static_cast<Size>(count_ - pointer_)))
                {
                    ShortenPath(url_);
                }
                else
                {
                    url_.path.Clear();
                }

                state_ = State::Path;
                --pointer_;
            }
        }
        else
        {
            state_ = State::Path;
            --pointer_;
        }

        return Status::Ok;

    case State::FileSlash:
        if (c == '/' || c == '\\')
        {
            state_ = State::FileHost;
            return Status::Ok;
        }

        if (base_ != nullptr && Equals(base_->scheme, "file"))
        {
            url_.hasHost = base_->hasHost;
            Ok(Assign(url_.host, base_->host));

            if (!StartsWithWindowsDriveLetter(in_ + pointer_, static_cast<Size>(count_ - pointer_))
                && FirstSegmentIsNormalizedDriveLetter(base_->path))
            {
                Size start;
                Size length;
                FirstSegment(base_->path, start, length);
                Ok(Append(url_.path, '/'));
                Ok(Append(url_.path, base_->path.Data() + start, length));
            }
        }

        state_ = State::Path;
        --pointer_;
        return Status::Ok;

    case State::FileHost:
        if (c == kEof || c == '/' || c == '\\' || c == '?' || c == '#')
        {
            --pointer_;

            if (!hasOverride && IsWindowsDriveLetter(buffer_.Data(), buffer_.Size(), false))
            {
                // The buffer is not reset: the path state uses it.
                for (Size i = 0; i < buffer_.Size(); ++i)
                {
                    Ok(PercentEncode(buffer_[i], EncodeSet::Path, pathBuffer_));
                }

                buffer_.Clear();
                state_ = State::Path;
                return Status::Ok;
            }

            if (buffer_.Size() == 0)
            {
                url_.hasHost = true;
                url_.host.Clear();

                if (hasOverride)
                {
                    done_ = true;
                    return Status::Ok;
                }

                state_ = State::PathStart;
                return Status::Ok;
            }

            Text host;
            const Status status = ParseHost(buffer_.Data(), buffer_.Size(), !Special(), host);

            if (status != Status::Ok)
            {
                return status;
            }

            if (Equals(host, "localhost"))
            {
                host.Clear();
            }

            url_.hasHost = true;
            url_.host.Swap(host);

            if (hasOverride)
            {
                done_ = true;
                return Status::Ok;
            }

            buffer_.Clear();
            state_ = State::PathStart;
            return Status::Ok;
        }

        Ok(!buffer_.PushBack(c).HasError());
        return Status::Ok;

    case State::PathStart:
        if (Special())
        {
            state_ = State::Path;

            if (c != '/' && c != '\\')
            {
                --pointer_;
            }
        }
        else if (!hasOverride && c == '?')
        {
            url_.hasQuery = true;
            url_.query.Clear();
            state_ = State::Query;
        }
        else if (!hasOverride && c == '#')
        {
            url_.hasFragment = true;
            url_.fragment.Clear();
            state_ = State::Fragment;
        }
        else if (c != kEof)
        {
            state_ = State::Path;

            if (c != '/')
            {
                --pointer_;
            }
        }
        else if (hasOverride && !url_.hasHost)
        {
            Ok(Append(url_.path, '/'));
        }

        return Status::Ok;

    case State::Path:
    {
        const bool slash = c == '/' || (Special() && c == '\\');

        if (c == kEof || slash || (!hasOverride && (c == '?' || c == '#')))
        {
            if (IsDoubleDot(pathBuffer_))
            {
                ShortenPath(url_);

                if (!slash)
                {
                    Ok(Append(url_.path, '/'));
                }
            }
            else if (IsSingleDot(pathBuffer_) && !slash)
            {
                Ok(Append(url_.path, '/'));
            }
            else if (!IsSingleDot(pathBuffer_))
            {
                if (Equals(url_.scheme, "file") && url_.path.Size() == 0 && pathBuffer_.Size() == 2
                    && IsAsciiAlpha(static_cast<u8>(pathBuffer_[0])) && (pathBuffer_[1] == ':' || pathBuffer_[1] == '|'))
                {
                    pathBuffer_[1] = ':';
                }

                Ok(Append(url_.path, '/'));
                Ok(Append(url_.path, pathBuffer_));
            }

            pathBuffer_.Clear();

            if (c == '?')
            {
                url_.hasQuery = true;
                url_.query.Clear();
                state_ = State::Query;
            }
            else if (c == '#')
            {
                url_.hasFragment = true;
                url_.fragment.Clear();
                state_ = State::Fragment;
            }

            return Status::Ok;
        }

        Ok(PercentEncode(c, EncodeSet::Path, pathBuffer_));
        return Status::Ok;
    }

    case State::OpaquePath:
        if (c == '?')
        {
            url_.hasQuery = true;
            url_.query.Clear();
            state_ = State::Query;
        }
        else if (c == '#')
        {
            url_.hasFragment = true;
            url_.fragment.Clear();
            state_ = State::Fragment;
        }
        else if (c == ' ')
        {
            const u32 next = At(pointer_ + 1);
            Ok(next == '?' || next == '#' ? Append(url_.path, "%20") : Append(url_.path, ' '));
        }
        else if (c != kEof)
        {
            Ok(PercentEncode(c, EncodeSet::C0Control, url_.path));
        }

        return Status::Ok;

    case State::Query:
        if ((!hasOverride && c == '#') || c == kEof)
        {
            if (c == '#')
            {
                url_.hasFragment = true;
                url_.fragment.Clear();
                state_ = State::Fragment;
            }
        }
        else
        {
            Ok(PercentEncode(c, Special() ? EncodeSet::SpecialQuery : EncodeSet::Query, url_.query));
        }

        return Status::Ok;

    case State::Fragment:
        if (c != kEof)
        {
            Ok(PercentEncode(c, EncodeSet::Fragment, url_.fragment));
        }

        return Status::Ok;

    case State::None:
        break;
    }

    return Status::Failure;
}

// Removes ASCII tab and newline everywhere and, without a state override,
// leading and trailing C0 control or space.
bool Preprocess(const char16_t* input, Size count, bool trim, Vector<u32>& out) noexcept
{
    Size start = 0;
    Size end = count;

    if (trim)
    {
        while (start < end && input[start] <= 0x20)
        {
            ++start;
        }

        while (end > start && input[end - 1] <= 0x20)
        {
            --end;
        }
    }

    Vector<u32> all;

    if (!ToCodePoints(input + start, end - start, all) || out.Reserve(all.Size()).HasError())
    {
        return false;
    }

    for (Size i = 0; i < all.Size(); ++i)
    {
        if (all[i] != 0x09 && all[i] != 0x0A && all[i] != 0x0D)
        {
            out.PushBack(all[i]).Ignore();
        }
    }

    return true;
}

Status ParseWithOverride(const char16_t* input, Size count, Url& url, State state) noexcept
{
    Vector<u32> codePoints;

    if (!Preprocess(input, count, false, codePoints))
    {
        return Status::OutOfMemory;
    }

    Parser parser(codePoints.Data(), codePoints.Size(), nullptr, url, state);
    return parser.Run();
}

bool CopyUrl(const Url& from, Url& to) noexcept
{
    to.hasHost = from.hasHost;
    to.port = from.port;
    to.opaquePath = from.opaquePath;
    to.hasQuery = from.hasQuery;
    to.hasFragment = from.hasFragment;
    return Assign(to.scheme, from.scheme) && Assign(to.username, from.username)
        && Assign(to.password, from.password) && Assign(to.host, from.host)
        && Assign(to.path, from.path) && Assign(to.query, from.query)
        && Assign(to.fragment, from.fragment);
}

// A setter runs the parser on `url` itself, so a failure part-way keeps
// what was already changed: setting the host to "example.com:invalid"
// changes the host and leaves the port (the standard's setters ignore the
// failure, and WPT expects exactly this).
Status SetWithOverride(Url& url, const char16_t* value, Size count, State state) noexcept
{
    const Status status = ParseWithOverride(value, count, url, state);
    return status == Status::OutOfMemory ? status : Status::Ok;
}

bool Serialize(const Url& url, bool excludeFragment, Text& out) noexcept
{
    bool ok = Append(out, url.scheme) && Append(out, ':');

    if (url.hasHost)
    {
        ok = ok && Append(out, "//");

        if (IncludesCredentials(url))
        {
            ok = ok && Append(out, url.username);

            if (url.password.Size() > 0)
            {
                ok = ok && Append(out, ':') && Append(out, url.password);
            }

            ok = ok && Append(out, '@');
        }

        ok = ok && Append(out, url.host);

        if (url.port != -1)
        {
            ok = ok && Append(out, ':') && AppendDecimal(out, static_cast<u32>(url.port));
        }
    }
    else if (!url.opaquePath && url.path.Size() >= 2 && url.path[0] == '/' && url.path[1] == '/')
    {
        ok = ok && Append(out, "/.");
    }

    ok = ok && Append(out, url.path);

    if (url.hasQuery)
    {
        ok = ok && Append(out, '?') && Append(out, url.query);
    }

    if (!excludeFragment && url.hasFragment)
    {
        ok = ok && Append(out, '#') && Append(out, url.fragment);
    }

    return ok;
}

bool SerializeOrigin(const Url& url, Text& out) noexcept
{
    if (Equals(url.scheme, "blob"))
    {
        // No blob URL store yet (Phase 10.7): the origin comes from the
        // path, when it parses as an HTTP(S) URL.
        Vector<char16_t> path;

        for (Size i = 0; i < url.path.Size(); ++i)
        {
            if (path.PushBack(static_cast<char16_t>(static_cast<u8>(url.path[i]))).HasError())
            {
                return false;
            }
        }

        Url pathUrl;
        const Status status = Parse(path.Data(), path.Size(), nullptr, pathUrl);

        if (status == Status::OutOfMemory)
        {
            return false;
        }

        if (status == Status::Ok && (Equals(pathUrl.scheme, "http") || Equals(pathUrl.scheme, "https")))
        {
            return SerializeOrigin(pathUrl, out);
        }

        return Append(out, "null");
    }

    if (SpecialPort(url.scheme) < 0)
    {
        // "file" (an opaque origin in Forge) and every scheme that is not
        // special.
        return Append(out, "null");
    }

    bool ok = Append(out, url.scheme) && Append(out, "://") && Append(out, url.host);

    if (url.port != -1)
    {
        ok = ok && Append(out, ':') && AppendDecimal(out, static_cast<u32>(url.port));
    }

    return ok;
}

bool IsEmpty(const char16_t*, Size count) noexcept
{
    return count == 0;
}

} // namespace

Status Parse(const char16_t* input, Size count, const Url* base, Url& out) noexcept
{
    Vector<u32> codePoints;

    if (!Preprocess(input, count, true, codePoints))
    {
        return Status::OutOfMemory;
    }

    Parser parser(codePoints.Data(), codePoints.Size(), base, out, State::None);
    return parser.Run();
}

Status Set(Url& url, Setter setter, const char16_t* value, Size count) noexcept
{
    switch (setter)
    {
    case Setter::Href:
    {
        Url parsed;
        const Status status = Parse(value, count, nullptr, parsed);

        if (status != Status::Ok)
        {
            return status;
        }

        return CopyUrl(parsed, url) ? Status::Ok : Status::OutOfMemory;
    }

    case Setter::Protocol:
    {
        Vector<char16_t> withColon;

        if (withColon.Reserve(count + 1).HasError())
        {
            return Status::OutOfMemory;
        }

        for (Size i = 0; i < count; ++i)
        {
            withColon.PushBack(value[i]).Ignore();
        }

        withColon.PushBack(u':').Ignore();
        return SetWithOverride(url, withColon.Data(), withColon.Size(), State::SchemeStart);
    }

    case Setter::Username:
    case Setter::Password:
    {
        if (CannotHaveCredentialsOrPort(url))
        {
            return Status::Ok;
        }

        Vector<u32> codePoints;
        Text encoded;

        if (!ToCodePoints(value, count, codePoints))
        {
            return Status::OutOfMemory;
        }

        for (Size i = 0; i < codePoints.Size(); ++i)
        {
            if (!PercentEncode(codePoints[i], EncodeSet::Userinfo, encoded))
            {
                return Status::OutOfMemory;
            }
        }

        (setter == Setter::Username ? url.username : url.password).Swap(encoded);
        return Status::Ok;
    }

    case Setter::Host:
    case Setter::Hostname:
        if (url.opaquePath)
        {
            return Status::Ok;
        }

        return SetWithOverride(url, value, count, setter == Setter::Host ? State::Host : State::Hostname);

    case Setter::Port:
        if (CannotHaveCredentialsOrPort(url))
        {
            return Status::Ok;
        }

        if (IsEmpty(value, count))
        {
            url.port = -1;
            return Status::Ok;
        }

        return SetWithOverride(url, value, count, State::Port);

    case Setter::Pathname:
    {
        if (url.opaquePath)
        {
            return Status::Ok;
        }

        url.path.Clear();
        return SetWithOverride(url, value, count, State::PathStart);
    }

    case Setter::Search:
    case Setter::Hash:
    {
        const bool search = setter == Setter::Search;
        const char16_t prefix = search ? u'?' : u'#';

        if (count == 0)
        {
            (search ? url.hasQuery : url.hasFragment) = false;
            (search ? url.query : url.fragment).Clear();
            return Status::Ok;
        }

        if (value[0] == prefix)
        {
            ++value;
            --count;
        }

        (search ? url.hasQuery : url.hasFragment) = true;
        (search ? url.query : url.fragment).Clear();
        return SetWithOverride(url, value, count, search ? State::Query : State::Fragment);
    }
    }

    return Status::Failure;
}

Status Canonicalize(Canonical kind, const char16_t* value, Size count, const char16_t* protocol,
                    Size protocolCount, Text& out) noexcept
{
    if (count == 0)
    {
        return Status::Ok;
    }

    if (kind == Canonical::Protocol)
    {
        static const char16_t kSuffix[] = u"://dummy.invalid/";
        Vector<char16_t> input;

        if (input.Reserve(count + 17).HasError())
        {
            return Status::OutOfMemory;
        }

        for (Size i = 0; i < count; ++i)
        {
            input.PushBack(value[i]).Ignore();
        }

        for (Size i = 0; kSuffix[i] != 0; ++i)
        {
            input.PushBack(kSuffix[i]).Ignore();
        }

        Url parsed;
        const Status status = Parse(input.Data(), input.Size(), nullptr, parsed);

        if (status != Status::Ok)
        {
            return status;
        }

        return Append(out, parsed.scheme) ? Status::Ok : Status::OutOfMemory;
    }

    if (kind == Canonical::Username || kind == Canonical::Password)
    {
        Vector<u32> codePoints;

        if (!ToCodePoints(value, count, codePoints))
        {
            return Status::OutOfMemory;
        }

        for (Size i = 0; i < codePoints.Size(); ++i)
        {
            if (!PercentEncode(codePoints[i], EncodeSet::Userinfo, out))
            {
                return Status::OutOfMemory;
            }
        }

        return Status::Ok;
    }

    // "Create a dummy URL": https://dummy.invalid/ (special, so hosts are
    // domains and backslashes are slashes), or a new, empty URL record for
    // the components whose standard steps start from one.
    Url url;
    const bool dummy = kind == Canonical::Hostname || kind == Canonical::Pathname;

    if (dummy)
    {
        static const char16_t kDummy[] = u"https://dummy.invalid/";

        if (Parse(kDummy, 22, nullptr, url) != Status::Ok)
        {
            return Status::OutOfMemory;
        }
    }

    State state = State::None;

    switch (kind)
    {
    case Canonical::Hostname:
        state = State::Hostname;
        break;

    case Canonical::Port:
        for (Size i = 0; i < protocolCount; ++i)
        {
            if (protocol[i] > 0x7F || !Append(url.scheme, static_cast<char>(protocol[i])))
            {
                return protocol[i] > 0x7F ? Status::Failure : Status::OutOfMemory;
            }
        }

        state = State::Port;
        break;

    case Canonical::Pathname:
        url.path.Clear();
        state = State::PathStart;
        break;

    case Canonical::OpaquePathname:
        url.opaquePath = true;
        state = State::OpaquePath;
        break;

    case Canonical::Search:
        url.hasQuery = true;
        state = State::Query;
        break;

    case Canonical::Hash:
        url.hasFragment = true;
        state = State::Fragment;
        break;

    default:
        return Status::Failure;
    }

    // The pathname steps parse "/-" + value when value does not start with
    // "/", and drop those two code points again.
    const bool leadingSlash = value[0] == u'/';
    Vector<char16_t> input;

    if (kind == Canonical::Pathname && !leadingSlash)
    {
        if (input.Reserve(count + 2).HasError())
        {
            return Status::OutOfMemory;
        }

        input.PushBack(u'/').Ignore();
        input.PushBack(u'-').Ignore();

        for (Size i = 0; i < count; ++i)
        {
            input.PushBack(value[i]).Ignore();
        }

        value = input.Data();
        count = input.Size();
    }

    const Status status = ParseWithOverride(value, count, url, state);

    if (status != Status::Ok)
    {
        return status;
    }

    switch (kind)
    {
    case Canonical::Hostname:
        return !url.hasHost || Append(out, url.host) ? Status::Ok : Status::OutOfMemory;

    case Canonical::Port:
        return url.port == -1 || AppendDecimal(out, static_cast<u32>(url.port)) ? Status::Ok : Status::OutOfMemory;

    case Canonical::Pathname:
    {
        const Size skip = leadingSlash ? 0 : (url.path.Size() >= 2 ? 2 : url.path.Size());
        return Append(out, url.path.Data() + skip, url.path.Size() - skip) ? Status::Ok : Status::OutOfMemory;
    }

    case Canonical::OpaquePathname:
        return Append(out, url.path) ? Status::Ok : Status::OutOfMemory;

    case Canonical::Search:
        return Append(out, url.query) ? Status::Ok : Status::OutOfMemory;

    case Canonical::Hash:
        return Append(out, url.fragment) ? Status::Ok : Status::OutOfMemory;

    default:
        return Status::Failure;
    }
}

bool Get(const Url& url, Getter getter, Text& out) noexcept
{
    switch (getter)
    {
    case Getter::Href:
        return Serialize(url, false, out);

    case Getter::Origin:
        return SerializeOrigin(url, out);

    case Getter::Protocol:
        return Append(out, url.scheme) && Append(out, ':');

    case Getter::Username:
        return Append(out, url.username);

    case Getter::Password:
        return Append(out, url.password);

    case Getter::Host:
        if (!url.hasHost)
        {
            return true;
        }

        if (url.port == -1)
        {
            return Append(out, url.host);
        }

        return Append(out, url.host) && Append(out, ':') && AppendDecimal(out, static_cast<u32>(url.port));

    case Getter::Hostname:
        return !url.hasHost || Append(out, url.host);

    case Getter::Port:
        return url.port == -1 || AppendDecimal(out, static_cast<u32>(url.port));

    case Getter::Pathname:
        return Append(out, url.path);

    case Getter::Search:
        return !url.hasQuery || url.query.Size() == 0 || (Append(out, '?') && Append(out, url.query));

    case Getter::Hash:
        return !url.hasFragment || url.fragment.Size() == 0 || (Append(out, '#') && Append(out, url.fragment));
    }

    return true;
}

bool SetEncodedQuery(Url& url, const char* query, Size count) noexcept
{
    url.query.Clear();
    url.hasQuery = count > 0;
    return Append(url.query, query, count);
}

bool FormParse(const char16_t* input, Size count, Vector<char16_t>& out, Vector<Size>& lengths) noexcept
{
    Vector<u8> bytes;

    if (!encoding::EncodeUtf8(input, count, bytes))
    {
        return false;
    }

    // Decodes bytes [start, end) with "+" as space, then UTF-8 decodes.
    auto emit = [&](Size start, Size end) {
        Vector<u8> decoded;

        for (Size i = start; i < end; ++i)
        {
            u8 byte = bytes[i] == '+' ? u8{ ' ' } : bytes[i];

            if (byte == '%' && i + 2 < end && IsAsciiHexDigit(bytes[i + 1]) && IsAsciiHexDigit(bytes[i + 2]))
            {
                byte = static_cast<u8>(HexValue(bytes[i + 1]) * 16 + HexValue(bytes[i + 2]));
                i += 2;
            }

            if (decoded.PushBack(byte).HasError())
            {
                return false;
            }
        }

        const Size before = out.Size();
        Size consumed = 0;

        if (encoding::DecodeUtf8(decoded.Data(), decoded.Size(), false, true, out, consumed) != encoding::Status::Ok)
        {
            return false;
        }

        return !lengths.PushBack(out.Size() - before).HasError();
    };

    Size start = 0;

    for (Size i = 0; i <= bytes.Size(); ++i)
    {
        if (i < bytes.Size() && bytes[i] != '&')
        {
            continue;
        }

        if (i > start)
        {
            Size equals = start;

            while (equals < i && bytes[equals] != '=')
            {
                ++equals;
            }

            if (!emit(start, equals) || !emit(equals < i ? equals + 1 : i, i))
            {
                return false;
            }
        }

        start = i + 1;
    }

    return true;
}

bool FormEncode(const char16_t* input, Size count, Text& out) noexcept
{
    Vector<u8> bytes;

    if (!encoding::EncodeUtf8(input, count, bytes))
    {
        return false;
    }

    for (Size i = 0; i < bytes.Size(); ++i)
    {
        if (!PercentEncodeByte(bytes[i], EncodeSet::Form, true, out))
        {
            return false;
        }
    }

    return true;
}

} // namespace forge::runtime::url
