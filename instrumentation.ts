// Next.js instrumentation hook: loads the Sentry SDK configs for the
// nodejs and edge runtimes. Each config file is a no-op when SENTRY_DSN is
// unset, so this is safe to ship without Sentry configured.
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    await import('./sentry.server.config')
  }
  if (process.env.NEXT_RUNTIME === 'edge') {
    await import('./sentry.edge.config')
  }
}
