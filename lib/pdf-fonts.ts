import path from 'path'
import { Font } from '@react-pdf/renderer'

/**
 * Font fallback for non-Latin client/freelancer names in invoice PDFs (#2262).
 *
 * Invoice names are picked from the Google Noto family so every script we
 * register shares the same visual weight/metrics. Each script is its own
 * registered family (react-pdf/fontkit resolve a font per `fontFamily`, not
 * per-glyph within one family — see docs/FONT_FALLBACK.md), so the right
 * family must be selected per text run via `fontFamilyFor()` below rather
 * than relying on automatic glyph fallback inside a single family.
 *
 * Licensing: all bundled files are Noto Sans, licensed under the SIL Open
 * Font License 1.1 (OFL-1.1) — see public/fonts/noto/LICENSE and
 * docs/FONT_FALLBACK.md for the full notice. Files were extracted from the
 * @fontsource/noto-sans, @fontsource/noto-sans-arabic and
 * @fontsource/noto-sans-sc npm packages (also OFL-1.1) and committed under
 * public/fonts/noto so invoice rendering does not depend on node_modules
 * layout or network access at render time.
 */

const FONTS_DIR = path.join(process.cwd(), 'public', 'fonts', 'noto')

export const FONT_FAMILY_LATIN = 'NotoSansLatin'
export const FONT_FAMILY_ARABIC = 'NotoSansArabic'
export const FONT_FAMILY_CJK = 'NotoSansCJK'

let registered = false

/**
 * Registers the Noto fallback families with react-pdf's Font registry.
 * Idempotent and safe to call on every PDF render; `Font.register` with the
 * same family name is a no-op the second time, but we also guard with a
 * module-level flag so repeated calls in the same process are cheap.
 */
export function registerPdfFonts(): void {
  if (registered) return

  Font.register({
    family: FONT_FAMILY_LATIN,
    fonts: [
      { src: path.join(FONTS_DIR, 'noto-sans-latin-400.woff') },
      { src: path.join(FONTS_DIR, 'noto-sans-latin-ext-400.woff') },
    ],
  })

  Font.register({
    family: FONT_FAMILY_ARABIC,
    fonts: [{ src: path.join(FONTS_DIR, 'noto-sans-arabic-400.woff') }],
  })

  // Partial CJK coverage only — see docs/FONT_FALLBACK.md's Caveats section.
  Font.register({
    family: FONT_FAMILY_CJK,
    fonts: [
      { src: path.join(FONTS_DIR, 'noto-sans-sc-100-400.woff') },
      { src: path.join(FONTS_DIR, 'noto-sans-sc-101-400.woff') },
    ],
  })

  registered = true
}

const ARABIC_RANGE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/
const CJK_RANGE =
  /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]/

export type PdfScript = 'latin' | 'arabic' | 'cjk'

/**
 * Detects the dominant script of a text run so the caller can pick a
 * registered font family with real glyph coverage for it. Client/freelancer
 * names are short, single-script strings in practice (a name is written
 * entirely in one script), so a presence check — rather than a full
 * per-character majority count — is enough and keeps this cheap to call on
 * every field of every invoice.
 */
export function detectScript(text: string): PdfScript {
  if (ARABIC_RANGE.test(text)) return 'arabic'
  if (CJK_RANGE.test(text)) return 'cjk'
  return 'latin'
}

/** Registered font family with the best available coverage for `text`. */
export function fontFamilyFor(text: string): string {
  switch (detectScript(text)) {
    case 'arabic':
      return FONT_FAMILY_ARABIC
    case 'cjk':
      return FONT_FAMILY_CJK
    default:
      return FONT_FAMILY_LATIN
  }
}
