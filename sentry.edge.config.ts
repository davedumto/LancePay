import * as Sentry from '@sentry/nextjs'
import { scrubSentryEvent } from './lib/sentry-scrub'

// Edge-runtime Sentry init. Disabled unless SENTRY_DSN is configured.
const dsn = process.env.SENTRY_DSN

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV,
    release: process.env.VERCEL_GIT_COMMIT_SHA,
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
    beforeSend: (event) => scrubSentryEvent(event),
  })
}
