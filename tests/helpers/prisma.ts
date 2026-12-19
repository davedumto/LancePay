import { vi } from 'vitest'

/**
 * Shared Prisma mock factories.
 *
 * `vi.mock('@/lib/db', ...)` is hoisted, so the factory cannot close over test
 * variables — it must build the mock inside the factory. Use:
 *
 * ```ts
 * vi.mock('@/lib/db', async () => {
 *   const { prismaMockModule } = await import('@/tests/helpers/prisma')
 *   return prismaMockModule()
 * })
 * ```
 *
 * then drive behaviour through the mocked module:
 *
 * ```ts
 * import { prisma } from '@/lib/db'
 * vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never)
 * ```
 *
 * `createPrismaMock()` returns a deep proxy: any `prisma.<model>.<method>` is a
 * stable `vi.fn()` (cached per model+method), and `prisma.$transaction`,
 * `prisma.$queryRaw`, etc. are plain `vi.fn()`s you can `mockImplementation`.
 */
export function createPrismaMock(): any {
  const fns = new Map<string, ReturnType<typeof vi.fn>>()

  const getFn = (key: string): ReturnType<typeof vi.fn> => {
    let fn = fns.get(key)
    if (!fn) {
      fn = vi.fn()
      fns.set(key, fn)
    }
    return fn
  }

  const modelProxy = (model: string) =>
    new Proxy(
      {},
      {
        get: (_target, prop) => {
          if (prop === 'then' || prop === 'catch' || prop === 'finally') {
            return undefined
          }
          return getFn(`${model}.${String(prop)}`)
        },
      },
    )

  return new Proxy(
    {},
    {
      get: (_target, prop) => {
        const key = String(prop)
        if (key.startsWith('$')) return getFn(key)
        return modelProxy(key)
      },
    },
  )
}

/** Module shape for `vi.mock('@/lib/db', ...)`. */
export function prismaMockModule() {
  return { prisma: createPrismaMock() }
}
