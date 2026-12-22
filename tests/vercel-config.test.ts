import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// Guards the Vercel function configuration added for #2098: pinned region,
// per-family maxDuration budgets, and a valid crons array.

const ROOT = path.resolve(__dirname, '..')
const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'))

describe('vercel.json function configuration', () => {
  it('pins functions to the Neon region (iad1 / us-east-1)', () => {
    expect(vercel.regions).toEqual(['iad1'])
  })

  it('sets maxDuration for cron routes', () => {
    expect(vercel.functions['app/api/cron/**/route.ts'].maxDuration).toBe(60)
  })

  it('sets maxDuration for webhook routes', () => {
    expect(vercel.functions['app/api/webhooks/**/route.ts'].maxDuration).toBe(30)
  })

  it('sets maxDuration for PDF generation routes', () => {
    for (const key of Object.keys(vercel.functions)) {
      if (key.includes('pdf')) {
        expect(vercel.functions[key].maxDuration).toBeGreaterThanOrEqual(30)
      }
    }
    expect(
      Object.keys(vercel.functions).some((k) => k.includes('pdf')),
    ).toBe(true)
  })

  it('keeps a valid crons array with path and schedule', () => {
    expect(Array.isArray(vercel.crons)).toBe(true)
    expect(vercel.crons.length).toBeGreaterThan(0)
    for (const cron of vercel.crons) {
      expect(cron.path).toMatch(/^\/api\/cron\//)
      expect(cron.schedule).toMatch(/^\S+ \S+ \S+ \S+ \S+$/)
    }
  })
})
