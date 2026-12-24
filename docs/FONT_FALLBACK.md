# Invoice PDF font fallback (#2262)

`lib/pdf.tsx` previously set `fontFamily: 'Helvetica'` for the entire invoice
PDF. Helvetica is one of react-pdf's built-in "standard 14" PDF fonts, which
only cover Latin-1 — a client or freelancer name with an accent (`José`,
`François`), Arabic script, or CJK characters silently rendered as missing
glyphs (`.notdef` boxes).

## How this is fixed

`lib/pdf-fonts.ts` registers three Noto Sans families with react-pdf's
`Font.register`, one per script, and exposes:

- `detectScript(text)` — presence-based Unicode range check: Arabic block,
  CJK block (CJK Unified Ideographs + Hiragana/Katakana + Hangul), else Latin.
- `fontFamilyFor(text)` — maps the detected script to a registered family.

`lib/pdf.tsx` applies `fontFamilyFor(...)` per text run (freelancer name,
client name, description) instead of a single fixed `fontFamily` for the
whole page. This is deliberate: react-pdf/fontkit resolve one font per
`fontFamily` value, not per-glyph fallback within a single family, so the
right family has to be selected per text run rather than relying on
automatic substitution.

## Font files

The `.woff` files under `public/fonts/noto/` were extracted from the
`@fontsource/noto-sans`, `@fontsource/noto-sans-arabic` and
`@fontsource/noto-sans-sc` npm packages and committed directly, so invoice
rendering does not depend on `node_modules` layout or on network access at
render time (the PDF route runs with `export const runtime = 'nodejs'`, so
local absolute file paths work for `Font.register`'s `src`).

| File | Family | Script | Weight |
|---|---|---|---|
| `noto-sans-latin-400.woff`, `noto-sans-latin-ext-400.woff` | NotoSansLatin | Latin + accented Latin | 400 |
| `noto-sans-arabic-400.woff` | NotoSansArabic | Arabic | 400 |
| `noto-sans-sc-100-400.woff`, `noto-sans-sc-101-400.woff` | NotoSansCJK | CJK (partial — see Caveats) | 400 |

## Licensing

All bundled font files are **Noto Sans**, licensed under the **SIL Open Font
License, Version 1.1 (OFL-1.1)** — a permissive license that explicitly
allows bundling, modifying and redistributing the font as part of a larger
software product. The full license text is at `public/fonts/noto/LICENSE`
(copied verbatim from the source npm packages, which are themselves
OFL-1.1-licensed). No attribution beyond keeping this license file is
required by the OFL for end-user-facing documents like a generated invoice.

## Caveats

- **CJK coverage is partial.** `@fontsource/noto-sans-sc` splits the full
  CJK Unified Ideographs range into many small per-weight subset files (by
  `unicode-range`) so browsers don't download the whole thing. Only two of
  those subset files could be reliably fetched in the environment this PR
  was built in; they're committed as-is, so **some CJK characters outside
  their two `unicode-range`s will still render as missing glyphs**. Full
  coverage requires bundling the complete weight-400 chunk set for
  `noto-sans-sc` (or switching to a single-file CJK font) as a follow-up.
- `detectScript`/`fontFamilyFor` classify by the *presence* of a script in
  the text, not a per-character majority vote. This is correct for the
  common case (a name is written entirely in one script) but a string that
  mixes scripts (e.g. a Latin name with an Arabic honorific) picks whichever
  range matches first; true per-glyph mixed-script rendering is out of scope
  here, since it needs real per-glyph font substitution, which react-pdf
  does not do automatically.
