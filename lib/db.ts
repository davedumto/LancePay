import { PrismaClient } from '@prisma/client'
import { buildDatabaseUrl, classifyConnectionMode, maskDatabaseHost } from './db-url'
import { logger } from './logger'

const globalForPrisma = global as unknown as { prisma: PrismaClient; loggedDbConnectionMode?: boolean }

// Runtime queries use the pooled Neon URL (DATABASE_URL) with serverless-safe
// pool settings; migrations use DIRECT_URL (see prisma/schema.prisma and
// docs/DEVOPS.md). When DATABASE_URL is unset Prisma reports it at connect time.
const datasourceUrl = buildDatabaseUrl(process.env.DATABASE_URL)

// Logged once per process (module-level, like the PrismaClient singleton
// below) so which mode is active is visible without touching an admin route,
// and so a DIRECT_URL mistakenly pointed at the pooler surfaces immediately
// instead of only showing up as confusing prepared-statement errors from
// `prisma migrate`. Never logs the URL itself — only its host and mode.
if (!globalForPrisma.loggedDbConnectionMode) {
  globalForPrisma.loggedDbConnectionMode = true

  logger.info(
    {
      mode: classifyConnectionMode(process.env.DATABASE_URL),
      host: maskDatabaseHost(process.env.DATABASE_URL),
    },
    'Database connection mode'
  )

  if (process.env.DIRECT_URL && classifyConnectionMode(process.env.DIRECT_URL) === 'pooled') {
    logger.warn(
      { host: maskDatabaseHost(process.env.DIRECT_URL) },
      'DIRECT_URL points at a pooled (PgBouncer) host — migrations need a direct connection, not a pooled one'
    )
  }
}

export const prisma = globalForPrisma.prisma || new PrismaClient({
  ...(datasourceUrl ? { datasourceUrl } : {}),
  log: process.env.NODE_ENV === 'development' ? ['query'] : [],
})

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma
