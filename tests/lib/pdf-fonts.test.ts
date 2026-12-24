import { describe, it, expect } from 'vitest'
import {
  detectScript,
  fontFamilyFor,
  FONT_FAMILY_LATIN,
  FONT_FAMILY_ARABIC,
  FONT_FAMILY_CJK,
} from '@/lib/pdf-fonts'

describe('detectScript (#2262)', () => {
  it('detects plain ASCII as latin', () => {
    expect(detectScript('John Doe')).toBe('latin')
  })

  it('detects accented Latin names as latin', () => {
    expect(detectScript('José García')).toBe('latin')
    expect(detectScript('François Müller')).toBe('latin')
  })

  it('detects Arabic script', () => {
    expect(detectScript('محمد العربي')).toBe('arabic')
  })

  it('detects CJK (Chinese) script', () => {
    expect(detectScript('王小明')).toBe('cjk')
  })

  it('detects CJK (Japanese hiragana/katakana) script', () => {
    expect(detectScript('たなか')).toBe('cjk')
    expect(detectScript('タナカ')).toBe('cjk')
  })

  it('detects CJK (Korean hangul) script', () => {
    expect(detectScript('김민준')).toBe('cjk')
  })

  it('treats an empty string as latin', () => {
    expect(detectScript('')).toBe('latin')
  })
})

describe('fontFamilyFor (#2262)', () => {
  it('maps latin text to the Latin Noto family', () => {
    expect(fontFamilyFor('Jane Smith')).toBe(FONT_FAMILY_LATIN)
  })

  it('maps Arabic text to the Arabic Noto family', () => {
    expect(fontFamilyFor('فاطمة الزهراء')).toBe(FONT_FAMILY_ARABIC)
  })

  it('maps CJK text to the CJK Noto family', () => {
    expect(fontFamilyFor('李小龍')).toBe(FONT_FAMILY_CJK)
  })
})
