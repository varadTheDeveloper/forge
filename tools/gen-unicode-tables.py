"""Generates runtime/UnicodeTables.inc (Phase 10.5, PHASE10_DESIGN.md section 8).

The tables are what the URL parser's IDNA processing (UTS #46, as the WHATWG
URL Standard uses it) needs, all from one Unicode version:

    the IDNA mapping table        valid / ignored / mapped / disallowed
    canonical decompositions      for NFC
    canonical combining classes   for NFC, and the CheckJoiners virama rule
    canonical compositions        for NFC (minus the composition exclusions)
    Bidi_Class                    for CheckBidi (RFC 5893)
    Joining_Type                  for CheckJoiners (RFC 5892, Appendix A)
    General_Category M*           a label must not start with a combining mark

The input is the folder of Unicode data files that the pinned engine's ICU
carries (intl/icu/source/data/unidata in the engine tree), so Forge's tables
are the Unicode version the engine itself was built with:

    norm2/uts46.txt               IdnaMappingTable.txt, in gennorm2 syntax
    UnicodeData.txt
    DerivedNormalizationProps.txt
    ppucd.txt                     ICU's preparsed UCD (Bidi_Class, Joining_Type,
                                  General_Category, with their defaults)

Usage (from the repository root):

    python tools/gen-unicode-tables.py <unidata folder> > runtime/UnicodeTables.inc

The files are read as data; nothing in them is executed. The output is
deterministic: running the script again on the same engine tree must give
the same file (a maintainer reruns it when the engine moves, then checks
runtime/UrlTest.cpp and the WPT data again). NFC over these tables was
checked against all of NormalizationTest.txt from the same folder
(1,195,148 comparisons) when they were generated.
"""

import os
import re
import sys

MAX_CP = 0x10FFFF

# IDNA statuses (UTS #46 non-transitional processing, UseSTD3ASCIIRules
# false: "deviation" and "disallowed_STD3_valid" are valid, and
# "disallowed_STD3_mapped" is mapped).
VALID, IGNORED, MAPPED, DISALLOWED = 0, 1, 2, 3

BIDI_CLASSES = ["L", "R", "AL", "EN", "ES", "ET", "AN", "CS", "NSM", "BN", "B", "S", "WS", "ON",
                "LRE", "LRO", "RLE", "RLO", "PDF", "LRI", "RLI", "FSI", "PDI"]
JOINING_TYPES = ["U", "C", "D", "L", "R", "T"]


def parse_range(text):
    if ".." in text:
        a, b = text.split("..")
        return int(a, 16), int(b, 16)
    return int(text, 16), int(text, 16)


def read_idna(path):
    """[(start, end, status, mapping)] covering 0..10FFFF."""
    entries = []
    version = None
    commented = re.compile(r"^#\s*([0-9A-F]+(?:\.\.[0-9A-F]+)?)\s*(valid|deviation|disallowed_STD3_valid|disallowed)\b")

    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.startswith("# Version:"):
                version = line.split(":", 1)[1].strip()
                continue

            if line.startswith("#"):
                # U+FFFD is disallowed; ICU comments it out instead of
                # mapping it to itself.
                if line.startswith("# FFFD (avoid circular mapping)"):
                    entries.append((0xFFFD, 0xFFFD, DISALLOWED, ()))
                    continue

                m = commented.match(line)
                if m:
                    start, end = parse_range(m.group(1))
                    status = DISALLOWED if m.group(2) == "disallowed" else VALID
                    entries.append((start, end, status, ()))
                continue

            data = line.split("#", 1)[0].strip()
            if not data:
                continue

            cps, mapping = data.split(">", 1)
            start, end = parse_range(cps.strip())
            mapping = tuple(int(x, 16) for x in mapping.split())

            if mapping == (0xFFFD,):
                entries.append((start, end, DISALLOWED, ()))
            elif not mapping:
                entries.append((start, end, IGNORED, ()))
            else:
                entries.append((start, end, MAPPED, mapping))

    entries.sort()
    expected = 0

    for start, end, _, _ in entries:
        if start != expected:
            raise SystemExit(f"uts46.txt: gap or overlap at U+{expected:04X} (next entry U+{start:04X})")
        expected = end + 1

    if expected != MAX_CP + 1:
        raise SystemExit("uts46.txt: does not cover every code point")

    # Merge neighbours with the same status (and no mapping).
    merged = []

    for entry in entries:
        if merged and entry[2] in (VALID, IGNORED, DISALLOWED) and merged[-1][2] == entry[2] \
                and merged[-1][1] + 1 == entry[0]:
            merged[-1] = (merged[-1][0], entry[1], entry[2], ())
        else:
            merged.append(entry)

    return merged, version


def read_unicode_data(path):
    """Canonical decompositions {cp: (cps)}, combining classes {cp: ccc}."""
    decompositions = {}
    ccc = {}

    with open(path, encoding="utf-8") as f:
        for line in f:
            fields = line.rstrip("\n").split(";")
            cp = int(fields[0], 16)

            if fields[3] != "0":
                ccc[cp] = int(fields[3])

            if fields[5] and not fields[5].startswith("<"):
                decompositions[cp] = tuple(int(x, 16) for x in fields[5].split())

    return decompositions, ccc


def read_exclusions(path):
    """Full_Composition_Exclusion code points."""
    excluded = set()

    with open(path, encoding="utf-8") as f:
        for line in f:
            data = line.split("#", 1)[0].strip()
            if not data:
                continue
            fields = [x.strip() for x in data.split(";")]
            if len(fields) >= 2 and fields[1] == "Full_Composition_Exclusion":
                start, end = parse_range(fields[0])
                excluded.update(range(start, end + 1))

    return excluded


def read_ppucd(path, wanted):
    """{property: list of 0x110000 values} for the `wanted` properties.

    ppucd semantics: a "defaults" line gives every code point's default
    values; a "block" line gives defaults for the "cp" lines inside the
    block; "cp" lines (one code point or a range) override those; and
    "unassigned" lines start from the "defaults" values (not the block's)."""
    values = {p: None for p in wanted}
    defaults = {}
    block = None  # (start, end, props)
    version = None

    def props_of(fields):
        props = {}
        for field in fields:
            if "=" in field:
                key, value = field.split("=", 1)
                props[key] = value
        return props

    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.rstrip("\n")
            if not line or line.startswith("#"):
                continue

            fields = line.split(";")
            kind = fields[0]

            if kind == "ucd":
                version = fields[1]
            elif kind == "defaults":
                defaults = props_of(fields[2:])
                for p in wanted:
                    values[p] = [defaults.get(p)] * (MAX_CP + 1)
            elif kind == "block":
                start, end = parse_range(fields[1])
                block = (start, end, props_of(fields[2:]))
            elif kind in ("cp", "unassigned"):
                start, end = parse_range(fields[1])
                own = props_of(fields[2:])
                base = dict(defaults)

                if kind == "cp" and block is not None and block[0] <= start and end <= block[1]:
                    base.update(block[2])

                base.update(own)

                for p in wanted:
                    value = base.get(p)
                    for cp in range(start, end + 1):
                        values[p][cp] = value

    return values, version


def ranges(values, keep):
    """[(start, end, value)] of runs whose value passes keep()."""
    out = []
    start = 0

    for cp in range(1, MAX_CP + 2):
        if cp == MAX_CP + 1 or values[cp] != values[start]:
            if keep(values[start]):
                out.append((start, cp - 1, values[start]))
            start = cp

    return out


def emit(lines):
    sys.stdout.write("\n".join(lines) + "\n")


def main():
    if len(sys.argv) != 2:
        raise SystemExit("usage: gen-unicode-tables.py <unidata folder>")

    folder = sys.argv[1]
    idna, idna_version = read_idna(os.path.join(folder, "norm2", "uts46.txt"))
    decompositions, ccc = read_unicode_data(os.path.join(folder, "UnicodeData.txt"))
    excluded = read_exclusions(os.path.join(folder, "DerivedNormalizationProps.txt"))
    props, ucd_version = read_ppucd(os.path.join(folder, "ppucd.txt"), ["bc", "jt", "gc"])

    if idna_version != ucd_version:
        raise SystemExit(f"Unicode versions differ: IDNA {idna_version}, UCD {ucd_version}")

    out = [
        "// Generated by tools/gen-unicode-tables.py from the Unicode Character",
        f"// Database {ucd_version} as carried by the pinned engine's ICU",
        "// (intl/icu/source/data/unidata). Do not edit by hand.",
        "// Included once, by runtime/Ucd.cpp.",
        "",
        f'constexpr const char kUnicodeVersion[] = "{ucd_version}";',
        "",
    ]

    # IDNA mapping table.
    pool = []
    rows = []

    for start, end, status, mapping in idna:
        offset = len(pool)
        pool.extend(mapping)
        rows.append(f"    {{0x{start:X}, 0x{end:X}, {status}, {len(mapping)}, {offset if mapping else 0}}},")

    out.append(f"constexpr Size kIdnaRangeCount = {len(rows)};")
    out.append("constexpr IdnaRange kIdnaRanges[kIdnaRangeCount] = {")
    out.extend(rows)
    out.append("};")
    out.append("")
    out.append(f"constexpr Size kIdnaMappingCount = {len(pool)};")
    out.append("constexpr u32 kIdnaMappings[kIdnaMappingCount] = {")
    for i in range(0, len(pool), 12):
        out.append("    " + ", ".join(f"0x{c:X}" for c in pool[i:i + 12]) + ",")
    out.append("};")
    out.append("")

    # Canonical decompositions (Hangul syllables are algorithmic, not listed).
    pool = []
    rows = []

    for cp in sorted(decompositions):
        mapping = decompositions[cp]
        rows.append(f"    {{0x{cp:X}, {len(pool)}, {len(mapping)}}},")
        pool.extend(mapping)

    out.append(f"constexpr Size kDecompositionCount = {len(rows)};")
    out.append("constexpr Decomposition kDecompositions[kDecompositionCount] = {")
    out.extend(rows)
    out.append("};")
    out.append(f"constexpr Size kDecompositionPoolSize = {len(pool)};")
    out.append("constexpr u32 kDecompositionPool[kDecompositionPoolSize] = {")
    for i in range(0, len(pool), 12):
        out.append("    " + ", ".join(f"0x{c:X}" for c in pool[i:i + 12]) + ",")
    out.append("};")
    out.append("")

    # Canonical compositions: every two-code-point canonical decomposition
    # whose composite is not excluded, sorted by (first, second).
    pairs = sorted((m[0], m[1], cp) for cp, m in decompositions.items()
                   if len(m) == 2 and cp not in excluded)
    out.append(f"constexpr Size kCompositionCount = {len(pairs)};")
    out.append("constexpr Composition kCompositions[kCompositionCount] = {")
    for first, second, cp in pairs:
        out.append(f"    {{0x{first:X}, 0x{second:X}, 0x{cp:X}}},")
    out.append("};")
    out.append("")

    # Canonical combining classes (non-zero runs).
    ccc_values = [0] * (MAX_CP + 1)
    for cp, value in ccc.items():
        ccc_values[cp] = value
    rows = ranges(ccc_values, lambda v: v != 0)
    out.append(f"constexpr Size kCombiningClassCount = {len(rows)};")
    out.append("constexpr PropertyRange kCombiningClasses[kCombiningClassCount] = {")
    for start, end, value in rows:
        out.append(f"    {{0x{start:X}, 0x{end:X}, {value}}},")
    out.append("};")
    out.append("")

    # Bidi_Class (runs other than L).
    bc = [BIDI_CLASSES.index(v) for v in props["bc"]]
    rows = ranges(bc, lambda v: v != 0)
    out.append("// Values: " + ", ".join(f"{i} {n}" for i, n in enumerate(BIDI_CLASSES)) + ".")
    out.append(f"constexpr Size kBidiClassCount = {len(rows)};")
    out.append("constexpr PropertyRange kBidiClasses[kBidiClassCount] = {")
    for start, end, value in rows:
        out.append(f"    {{0x{start:X}, 0x{end:X}, {value}}},")
    out.append("};")
    out.append("")

    # Joining_Type (runs other than U).
    jt = [JOINING_TYPES.index(v) for v in props["jt"]]
    rows = ranges(jt, lambda v: v != 0)
    out.append("// Values: " + ", ".join(f"{i} {n}" for i, n in enumerate(JOINING_TYPES)) + ".")
    out.append(f"constexpr Size kJoiningTypeCount = {len(rows)};")
    out.append("constexpr PropertyRange kJoiningTypes[kJoiningTypeCount] = {")
    for start, end, value in rows:
        out.append(f"    {{0x{start:X}, 0x{end:X}, {value}}},")
    out.append("};")
    out.append("")

    # General_Category Mn, Mc, Me.
    marks = [1 if v in ("Mn", "Mc", "Me") else 0 for v in props["gc"]]
    rows = ranges(marks, lambda v: v != 0)
    out.append(f"constexpr Size kMarkCount = {len(rows)};")
    out.append("constexpr PropertyRange kMarks[kMarkCount] = {")
    for start, end, _ in rows:
        out.append(f"    {{0x{start:X}, 0x{end:X}, 1}},")
    out.append("};")

    emit(out)


if __name__ == "__main__":
    main()
