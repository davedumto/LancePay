import * as Sentry from '@sentry/nextjs'
import { scrubSentryEvent } from './lib/sentry-scrub'

// Client-side Sentry init (App Router). Disabled unless
// NEXT_PUBLIC_SENTRY_DSN is configured.
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN

Sentry.init({
  dsn,
  environment: process.env.NEXT_PUBLIC_APP_ENV ?? process.env.NODE_ENV,
  tracesSampleRate: Number(process.env.NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
  beforeSend: (event) => scrubSentryEvent(event),
})
