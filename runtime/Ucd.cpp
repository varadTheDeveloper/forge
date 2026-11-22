#include "runtime/Ucd.h"

namespace forge::runtime::ucd
{

using forge::core::Size;
using forge::core::u8;
using forge::core::u16;
using forge::core::u32;
using forge::core::Vector;

namespace
{

// The row layouts tools/gen-unicode-tables.py writes.
struct IdnaRange
{
    u32 start;
    u32 end;
    u8 status;
    u8 mapLength;
    u16 mapOffset;
};

struct Decomposition
{
    u32 codePoint;
    u16 offset;
    u8 length;
};

struct Composition
{
    u32 first;
    u32 second;
    u32 composite;
};

struct PropertyRange
{
    u32 start;
    u32 end;
    u8 value;
};

#include "runtime/UnicodeTables.inc"

// Hangul syllables (Unicode chapter 3.12) are composed algorithmically.
constexpr u32 kSBase = 0xAC00;
constexpr u32 kLBase = 0x1100;
constexpr u32 kVBase = 0x1161;
constexpr u32 kTBase = 0x11A7;
constexpr u32 kLCount = 19;
constexpr u32 kVCount = 21;
constexpr u32 kTCount = 28;
constexpr u32 kNCount = kVCount * kTCount;
constexpr u32 kSCount = kLCount * kNCount;

// Index of the range containing `codePoint`, or `count` if none does.
template <typename Row>
Size FindRange(const Row* rows, Size count, u32 codePoint) noexcept
{
    Size low = 0;
    Size high = count;

    while (low < high)
    {
        const Size middle = low + (high - low) / 2;

        if (rows[middle].end < codePoint)
        {
            low = middle + 1;
        }
        else if (rows[middle].start > codePoint)
        {
            high = middle;
        }
        else
        {
            return middle;
        }
    }

    return count;
}

u8 PropertyValue(const PropertyRange* rows, Size count, u32 codePoint, u8 fallback) noexcept
{
    const Size index = FindRange(rows, count, codePoint);
    return index == count ? fallback : rows[index].value;
}

const Decomposition* FindDecomposition(u32 codePoint) noexcept
{
    Size low = 0;
    Size high = kDecompositionCount;

    while (low < high)
    {
        const Size middle = low + (high - low) / 2;

        if (kDecompositions[middle].codePoint < codePoint)
        {
            low = middle + 1;
        }
        else if (kDecompositions[middle].codePoint > codePoint)
        {
            high = middle;
        }
        else
        {
            return &kDecompositions[middle];
        }
    }

    return nullptr;
}

// Appends the full canonical decomposition of `codePoint`. The table holds
// single-step decompositions, so this recurses (at most a few levels).
bool Decompose(u32 codePoint, Vector<u32>& out) noexcept
{
    if (codePoint >= kSBase && codePoint < kSBase + kSCount)
    {
        const u32 index = codePoint - kSBase;

        if (out.PushBack(kLBase + index / kNCount).HasError()
            || out.PushBack(kVBase + (index % kNCount) / kTCount).HasError())
        {
            return false;
        }

        if (index % kTCount != 0)
        {
            return !out.PushBack(kTBase + index % kTCount).HasError();
        }

        return true;
    }

    const Decomposition* row = FindDecomposition(codePoint);

    if (row == nullptr)
    {
        return !out.PushBack(codePoint).HasError();
    }

    for (Size i = 0; i < row->length; ++i)
    {
        if (!Decompose(kDecompositionPool[row->offset + i], out))
        {
            return false;
        }
    }

    return true;
}

} // namespace

const char* UnicodeVersion() noexcept
{
    return kUnicodeVersion;
}

IdnaEntry IdnaLookup(u32 codePoint) noexcept
{
    const Size index = FindRange(kIdnaRanges, kIdnaRangeCount, codePoint);

    if (index == kIdnaRangeCount)
    {
        return { IdnaStatus::Disallowed, nullptr, 0 };
    }

    const IdnaRange& row = kIdnaRanges[index];
    return { static_cast<IdnaStatus>(row.status), kIdnaMappings + row.mapOffset, row.mapLength };
}

u8 CombiningClass(u32 codePoint) noexcept
{
    return PropertyValue(kCombiningClasses, kCombiningClassCount, codePoint, 0);
}

BidiClass GetBidiClass(u32 codePoint) noexcept
{
    return static_cast<BidiClass>(PropertyValue(kBidiClasses, kBidiClassCount, codePoint, 0));
}

JoiningType GetJoiningType(u32 codePoint) noexcept
{
    return static_cast<JoiningType>(PropertyValue(kJoiningTypes, kJoiningTypeCount, codePoint, 0));
}

bool IsMark(u32 codePoint) noexcept
{
    return FindRange(kMarks, kMarkCount, codePoint) != kMarkCount;
}

u32 Compose(u32 first, u32 second) noexcept
{
    // L + V, and LV + T.
    if (first >= kLBase && first < kLBase + kLCount && second >= kVBase && second < kVBase + kVCount)
    {
        return kSBase + ((first - kLBase) * kVCount + (second - kVBase)) * kTCount;
    }

    if (first >= kSBase && first < kSBase + kSCount && (first - kSBase) % kTCount == 0
        && second > kTBase && second < kTBase + kTCount)
    {
        return first + (second - kTBase);
    }

    Size low = 0;
    Size high = kCompositionCount;

    while (low < high)
    {
        const Size middle = low + (high - low) / 2;
        const Composition& row = kCompositions[middle];

        if (row.first < first || (row.first == first && row.second < second))
        {
            low = middle + 1;
        }
        else if (row.first > first || row.second > second)
        {
            high = middle;
        }
        else
        {
            return row.composite;
        }
    }

    return 0;
}

bool ToNfc(const u32* codePoints, Size count, Vector<u32>& out) noexcept
{
    // 1. Canonical decomposition.
    Vector<u32> decomposed;

    if (decomposed.Reserve(count).HasError())
    {
        return false;
    }

    for (Size i = 0; i < count; ++i)
    {
        if (!Decompose(codePoints[i], decomposed))
        {
            return false;
        }
    }

    // 2. Canonical ordering: a stable sort, by combining class, of each run
    //    of non-starters (insertion sort; runs are short).
    for (Size i = 1; i < decomposed.Size(); ++i)
    {
        const u32 current = decomposed[i];
        const u8 currentClass = CombiningClass(current);

        if (currentClass == 0)
        {
            continue;
        }

        Size j = i;

        while (j > 0)
        {
            const u8 previousClass = CombiningClass(decomposed[j - 1]);

            if (previousClass == 0 || previousClass <= currentClass)
            {
                break;
            }

            decomposed[j] = decomposed[j - 1];
            --j;
        }

        decomposed[j] = current;
    }

    // 3. Canonical composition. A character can combine with the last
    //    starter unless something between them blocks it: every character
    //    between is a non-starter (a starter would have become the last
    //    starter), so it is blocked when the previous one's class is not
    //    lower than its own.
    Size starter = 0;
    bool haveStarter = false;

    for (Size i = 0; i < decomposed.Size(); ++i)
    {
        const u32 codePoint = decomposed[i];
        const u8 cls = CombiningClass(codePoint);

        if (haveStarter)
        {
            const bool adjacent = out.Size() - 1 == starter;
            const u8 previousClass = adjacent ? 0 : CombiningClass(out[out.Size() - 1]);

            if (adjacent || previousClass < cls)
            {
                const u32 composite = Compose(out[starter], codePoint);

                if (composite != 0)
                {
                    out[starter] = composite;
                    continue;
                }
            }
        }

        if (cls == 0)
        {
            starter = out.Size();
            haveStarter = true;
        }

        if (out.PushBack(codePoint).HasError())
        {
            return false;
        }
    }

    return true;
}

} // namespace forge::runtime::ucd
