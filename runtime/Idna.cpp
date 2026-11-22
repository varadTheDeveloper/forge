#include "runtime/Idna.h"

#include "runtime/Ucd.h"

namespace forge::runtime::idna
{

using forge::core::Size;
using forge::core::u32;
using forge::core::Vector;
using ucd::BidiClass;
using ucd::JoiningType;

namespace
{

// RFC 3492 section 5.
constexpr u32 kBase = 36;
constexpr u32 kTMin = 1;
constexpr u32 kTMax = 26;
constexpr u32 kSkew = 38;
constexpr u32 kDamp = 700;
constexpr u32 kInitialBias = 72;
constexpr u32 kInitialN = 128;
constexpr u32 kMaxInt = 0xFFFFFFFFu;

u32 Adapt(u32 delta, u32 points, bool first) noexcept
{
    delta = first ? delta / kDamp : delta / 2;
    delta += delta / points;
    u32 k = 0;

    while (delta > ((kBase - kTMin) * kTMax) / 2)
    {
        delta /= kBase - kTMin;
        k += kBase;
    }

    return k + (kBase - kTMin + 1) * delta / (delta + kSkew);
}

u32 Threshold(u32 k, u32 bias) noexcept
{
    if (k <= bias)
    {
        return kTMin;
    }

    if (k >= bias + kTMax)
    {
        return kTMax;
    }

    return k - bias;
}

// A Punycode digit's value, or kBase if `c` is not one.
u32 DigitValue(char c) noexcept
{
    if (c >= '0' && c <= '9')
    {
        return static_cast<u32>(c - '0') + 26;
    }

    if (c >= 'a' && c <= 'z')
    {
        return static_cast<u32>(c - 'a');
    }

    if (c >= 'A' && c <= 'Z')
    {
        return static_cast<u32>(c - 'A');
    }

    return kBase;
}

char Digit(u32 value) noexcept
{
    return static_cast<char>(value < 26 ? 'a' + value : '0' + (value - 26));
}

bool IsAscii(const u32* codePoints, Size count) noexcept
{
    for (Size i = 0; i < count; ++i)
    {
        if (codePoints[i] > 0x7F)
        {
            return false;
        }
    }

    return true;
}

bool StartsWithAce(const u32* label, Size count) noexcept
{
    return count >= 4 && label[0] == 'x' && label[1] == 'n' && label[2] == '-' && label[3] == '-';
}

// RFC 5892 appendix A.1 and A.2 (CheckJoiners).
bool JoinersValid(const u32* label, Size count) noexcept
{
    constexpr forge::core::u8 kVirama = 9;

    for (Size i = 0; i < count; ++i)
    {
        if (label[i] != 0x200C && label[i] != 0x200D)
        {
            continue;
        }

        if (i > 0 && ucd::CombiningClass(label[i - 1]) == kVirama)
        {
            continue;
        }

        if (label[i] == 0x200D)
        {
            return false;
        }

        // ZWNJ: (L | D) T* ZWNJ T* (R | D).
        bool before = false;

        for (Size j = i; j > 0; --j)
        {
            const JoiningType type = ucd::GetJoiningType(label[j - 1]);

            if (type == JoiningType::T)
            {
                continue;
            }

            before = type == JoiningType::L || type == JoiningType::D;
            break;
        }

        bool after = false;

        for (Size j = i + 1; j < count; ++j)
        {
            const JoiningType type = ucd::GetJoiningType(label[j]);

            if (type == JoiningType::T)
            {
                continue;
            }

            after = type == JoiningType::R || type == JoiningType::D;
            break;
        }

        if (!before || !after)
        {
            return false;
        }
    }

    return true;
}

bool IsRtlLabel(const u32* label, Size count) noexcept
{
    for (Size i = 0; i < count; ++i)
    {
        const BidiClass type = ucd::GetBidiClass(label[i]);

        if (type == BidiClass::R || type == BidiClass::AL || type == BidiClass::AN)
        {
            return true;
        }
    }

    return false;
}

// RFC 5893 section 2, rules 1 to 6 (CheckBidi, in a Bidi domain name).
bool BidiValid(const u32* label, Size count) noexcept
{
    if (count == 0)
    {
        return true;
    }

    const BidiClass first = ucd::GetBidiClass(label[0]);

    // Rule 1.
    if (first != BidiClass::L && first != BidiClass::R && first != BidiClass::AL)
    {
        return false;
    }

    // The last character that is not NSM.
    Size last = count;

    while (last > 0 && ucd::GetBidiClass(label[last - 1]) == BidiClass::NSM)
    {
        --last;
    }

    if (last == 0)
    {
        return false;
    }

    const BidiClass end = ucd::GetBidiClass(label[last - 1]);

    if (first == BidiClass::L)
    {
        // Rules 5 and 6.
        for (Size i = 0; i < count; ++i)
        {
            switch (ucd::GetBidiClass(label[i]))
            {
            case BidiClass::L: case BidiClass::EN: case BidiClass::ES: case BidiClass::CS:
            case BidiClass::ET: case BidiClass::ON: case BidiClass::BN: case BidiClass::NSM:
                break;
            default:
                return false;
            }
        }

        return end == BidiClass::L || end == BidiClass::EN;
    }

    // Rules 2, 3 and 4.
    bool hasEn = false;
    bool hasAn = false;

    for (Size i = 0; i < count; ++i)
    {
        switch (ucd::GetBidiClass(label[i]))
        {
        case BidiClass::EN:
            hasEn = true;
            break;
        case BidiClass::AN:
            hasAn = true;
            break;
        case BidiClass::R: case BidiClass::AL: case BidiClass::ES: case BidiClass::CS:
        case BidiClass::ET: case BidiClass::ON: case BidiClass::BN: case BidiClass::NSM:
            break;
        default:
            return false;
        }
    }

    if (hasEn && hasAn)
    {
        return false;
    }

    return end == BidiClass::R || end == BidiClass::AL || end == BidiClass::EN || end == BidiClass::AN;
}

// UTS #46 section 4.1 validity criteria for one label, with the options of
// the header comment. `decoded` is for labels decoded from Punycode (other
// labels were normalized by the processing step).
Status LabelValid(const u32* label, Size count, bool decoded) noexcept
{
    if (decoded)
    {
        // Criterion 1: in NFC.
        Vector<u32> normalized;

        if (!ucd::ToNfc(label, count, normalized))
        {
            return Status::OutOfMemory;
        }

        if (normalized.Size() != count)
        {
            return Status::Failure;
        }

        for (Size i = 0; i < count; ++i)
        {
            if (normalized[i] != label[i])
            {
                return Status::Failure;
            }
        }

        // Criterion 3 (CheckHyphens is false): must not begin with "xn--".
        if (StartsWithAce(label, count))
        {
            return Status::Failure;
        }
    }

    // Criterion 5: no FULL STOP. Criterion 6: does not begin with a mark.
    if (count > 0 && ucd::IsMark(label[0]))
    {
        return Status::Failure;
    }

    // Criterion 7: every code point is valid.
    for (Size i = 0; i < count; ++i)
    {
        if (label[i] == '.' || ucd::IdnaLookup(label[i]).status != ucd::IdnaStatus::Valid)
        {
            return Status::Failure;
        }
    }

    // Criterion 8: CheckJoiners.
    return JoinersValid(label, count) ? Status::Ok : Status::Failure;
}

struct Label
{
    Size start;   // in `unicode`
    Size length;
    Size asciiStart;  // for an "xn--" label: its original text in `mapped`
    Size asciiLength;
    bool ace;
};

} // namespace

Status PunycodeDecode(const char* input, Size count, Vector<u32>& out) noexcept
{
    if (count > kMaxPunycodeLabel)
    {
        return Status::Failure;
    }

    const Size base = out.Size();
    Size delimiter = count;

    for (Size i = count; i > 0; --i)
    {
        if (input[i - 1] == '-')
        {
            delimiter = i - 1;
            break;
        }
    }

    Size position = 0;

    if (delimiter != count)
    {
        for (Size i = 0; i < delimiter; ++i)
        {
            if (static_cast<unsigned char>(input[i]) > 0x7F)
            {
                return Status::Failure;
            }

            if (out.PushBack(static_cast<u32>(static_cast<unsigned char>(input[i]))).HasError())
            {
                return Status::OutOfMemory;
            }
        }

        position = delimiter + 1;
    }

    u32 n = kInitialN;
    u32 i = 0;
    u32 bias = kInitialBias;

    while (position < count)
    {
        const u32 oldI = i;
        u32 w = 1;

        for (u32 k = kBase;; k += kBase)
        {
            if (position >= count)
            {
                return Status::Failure;
            }

            const u32 digit = DigitValue(input[position++]);

            if (digit >= kBase || digit > (kMaxInt - i) / w)
            {
                return Status::Failure;
            }

            i += digit * w;
            const u32 t = Threshold(k, bias);

            if (digit < t)
            {
                break;
            }

            if (w > kMaxInt / (kBase - t))
            {
                return Status::Failure;
            }

            w *= kBase - t;
        }

        const u32 length = static_cast<u32>(out.Size() - base) + 1;
        bias = Adapt(i - oldI, length, oldI == 0);

        if (i / length > kMaxInt - n)
        {
            return Status::Failure;
        }

        n += i / length;
        i %= length;

        if (n > 0x10FFFF || (n >= 0xD800 && n <= 0xDFFF) || length > kMaxPunycodeLabel)
        {
            return Status::Failure;
        }

        // Insert n at index i.
        if (out.PushBack(0).HasError())
        {
            return Status::OutOfMemory;
        }

        for (Size j = out.Size() - 1; j > base + i; --j)
        {
            out[j] = out[j - 1];
        }

        out[base + i] = n;
        ++i;
    }

    return Status::Ok;
}

Status PunycodeEncode(const u32* codePoints, Size count, Vector<char>& out) noexcept
{
    if (count > kMaxPunycodeLabel)
    {
        return Status::Failure;
    }

    u32 basic = 0;

    for (Size j = 0; j < count; ++j)
    {
        if (codePoints[j] < 0x80)
        {
            if (out.PushBack(static_cast<char>(codePoints[j])).HasError())
            {
                return Status::OutOfMemory;
            }

            ++basic;
        }
    }

    if (basic > 0 && out.PushBack('-').HasError())
    {
        return Status::OutOfMemory;
    }

    u32 n = kInitialN;
    u32 delta = 0;
    u32 bias = kInitialBias;
    u32 handled = basic;

    while (handled < count)
    {
        u32 m = kMaxInt;

        for (Size j = 0; j < count; ++j)
        {
            if (codePoints[j] >= n && codePoints[j] < m)
            {
                m = codePoints[j];
            }
        }

        if (m - n > (kMaxInt - delta) / (handled + 1))
        {
            return Status::Failure;
        }

        delta += (m - n) * (handled + 1);
        n = m;

        for (Size j = 0; j < count; ++j)
        {
            if (codePoints[j] < n && ++delta == 0)
            {
                return Status::Failure;
            }

            if (codePoints[j] != n)
            {
                continue;
            }

            u32 q = delta;

            for (u32 k = kBase;; k += kBase)
            {
                const u32 t = Threshold(k, bias);

                if (q < t)
                {
                    break;
                }

                if (out.PushBack(Digit(t + (q - t) % (kBase - t))).HasError())
                {
                    return Status::OutOfMemory;
                }

                q = (q - t) / (kBase - t);
            }

            if (out.PushBack(Digit(q)).HasError())
            {
                return Status::OutOfMemory;
            }

            bias = Adapt(delta, handled + 1, handled == basic);
            delta = 0;
            ++handled;
        }

        ++delta;
        ++n;
    }

    return Status::Ok;
}

Status DomainToAscii(const u32* domain, Size count, Vector<char>& out) noexcept
{
    const Size outBase = out.Size();

    // An ASCII domain is lowercased without UTS #46 validation, "xn--"
    // labels included (even invalid Punycode such as "xn--a"). This is the
    // URL Standard's ASCII fast path as the WPT data at the pinned commit
    // expects it: every ASCII IdnaTestV2 case that UTS #46 rejects maps to
    // the lowercased input there.
    const bool fast = IsAscii(domain, count);

    if (fast)
    {
        for (Size i = 0; i < count; ++i)
        {
            const u32 c = domain[i] >= 'A' && domain[i] <= 'Z' ? domain[i] + 0x20 : domain[i];

            if (out.PushBack(static_cast<char>(c)).HasError())
            {
                return Status::OutOfMemory;
            }
        }

        return out.Size() == outBase ? Status::Failure : Status::Ok;
    }

    // UTS #46 section 4 steps 1 (map) and 2 (normalize). Disallowed code
    // points stay; the validity check rejects them.
    Vector<u32> mapped;

    if (mapped.Reserve(count).HasError())
    {
        return Status::OutOfMemory;
    }

    for (Size i = 0; i < count; ++i)
    {
        const ucd::IdnaEntry entry = ucd::IdnaLookup(domain[i]);

        if (entry.status == ucd::IdnaStatus::Ignored)
        {
            continue;
        }

        if (entry.status == ucd::IdnaStatus::Mapped)
        {
            for (Size j = 0; j < entry.mappingLength; ++j)
            {
                if (mapped.PushBack(entry.mapping[j]).HasError())
                {
                    return Status::OutOfMemory;
                }
            }

            continue;
        }

        if (mapped.PushBack(domain[i]).HasError())
        {
            return Status::OutOfMemory;
        }
    }

    Vector<u32> normalized;

    if (!ucd::ToNfc(mapped.Data(), mapped.Size(), normalized))
    {
        return Status::OutOfMemory;
    }

    // Steps 3 and 4: break into labels and convert/validate each. The
    // Unicode form of every label goes to `unicode`.
    Vector<u32> unicode;
    Vector<Label> labels;
    Size start = 0;
    bool failed = false;

    for (Size end = 0; end <= normalized.Size(); ++end)
    {
        if (end < normalized.Size() && normalized[end] != '.')
        {
            continue;
        }

        const u32* text = normalized.Data() + start;
        const Size length = end - start;
        Label label{ unicode.Size(), 0, start, length, false };
        Status status = Status::Ok;

        if (StartsWithAce(text, length))
        {
            label.ace = true;

            if (!IsAscii(text, length))
            {
                status = Status::Failure;
            }
            else
            {
                char ascii[kMaxPunycodeLabel];
                const Size asciiLength = length - 4;

                if (asciiLength > kMaxPunycodeLabel)
                {
                    status = Status::Failure;
                }
                else
                {
                    for (Size j = 0; j < asciiLength; ++j)
                    {
                        ascii[j] = static_cast<char>(text[4 + j]);
                    }

                    status = PunycodeDecode(ascii, asciiLength, unicode);
                }

                if (status == Status::Ok)
                {
                    label.length = unicode.Size() - label.start;
                    const u32* decoded = unicode.Data() + label.start;

                    // An empty or all-ASCII result is an error (UTS #46
                    // section 4 step 4.1.3).
                    if (label.length == 0 || IsAscii(decoded, label.length))
                    {
                        status = Status::Failure;
                    }
                    else
                    {
                        status = LabelValid(decoded, label.length, true);
                    }
                }
            }
        }
        else
        {
            for (Size j = 0; j < length; ++j)
            {
                if (unicode.PushBack(text[j]).HasError())
                {
                    return Status::OutOfMemory;
                }
            }

            label.length = length;
            status = LabelValid(unicode.Data() + label.start, length, false);
        }

        if (status == Status::OutOfMemory)
        {
            return status;
        }

        if (status == Status::Failure)
        {
            failed = true;
        }

        if (labels.PushBack(label).HasError())
        {
            return Status::OutOfMemory;
        }

        start = end + 1;
    }

    if (failed)
    {
        return Status::Failure;
    }

    // Validity criterion 9 (CheckBidi): in a Bidi domain name (one with an
    // RTL label), every label must satisfy RFC 5893.
    bool bidiDomain = false;

    for (Size i = 0; i < labels.Size() && !bidiDomain; ++i)
    {
        bidiDomain = IsRtlLabel(unicode.Data() + labels[i].start, labels[i].length);
    }

    if (bidiDomain)
    {
        for (Size i = 0; i < labels.Size(); ++i)
        {
            if (!BidiValid(unicode.Data() + labels[i].start, labels[i].length))
            {
                return Status::Failure;
            }
        }
    }

    // ToASCII: Punycode-encode the labels that are not ASCII. An "xn--"
    // label keeps its (validated, lowercase) original text.
    for (Size i = 0; i < labels.Size(); ++i)
    {
        const Label& label = labels[i];

        if (i > 0 && out.PushBack('.').HasError())
        {
            return Status::OutOfMemory;
        }

        if (label.ace)
        {
            for (Size j = 0; j < label.asciiLength; ++j)
            {
                if (out.PushBack(static_cast<char>(normalized[label.asciiStart + j])).HasError())
                {
                    return Status::OutOfMemory;
                }
            }

            continue;
        }

        const u32* text = unicode.Data() + label.start;

        if (IsAscii(text, label.length))
        {
            for (Size j = 0; j < label.length; ++j)
            {
                if (out.PushBack(static_cast<char>(text[j])).HasError())
                {
                    return Status::OutOfMemory;
                }
            }

            continue;
        }

        if (out.PushBack('x').HasError() || out.PushBack('n').HasError()
            || out.PushBack('-').HasError() || out.PushBack('-').HasError())
        {
            return Status::OutOfMemory;
        }

        const Status status = PunycodeEncode(text, label.length, out);

        if (status != Status::Ok)
        {
            return status;
        }
    }

    return out.Size() == outBase ? Status::Failure : Status::Ok;
}

} // namespace forge::runtime::idna
