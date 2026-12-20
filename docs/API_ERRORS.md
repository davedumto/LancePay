# API Error Envelope

All JSON error responses from `/api/**` REST routes use one canonical
envelope so SDK authors and the frontend parse a single shape:

```json
{
  "error": {
    "code": "INVALID_CURSOR",
    "message": "Invalid cursor",
    "details": { "field": "cursor" }
  }
}
```

| Field     | Required | Description                                                                 |
| --------- | -------- | --------------------------------------------------------------------------- |
| `code`    | yes      | Stable `SCREAMING_SNAKE_CASE` identifier clients can switch on. Never reuse a code for a different meaning. |
| `message` | yes      | Human-readable description safe to display.                                  |
| `details` | no       | Structured context (field errors, screening status, limits, etc.).          |

## Common codes

`UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `BAD_REQUEST`, `INVALID_CURSOR`,
`INVALID_LIMIT`, `CONFLICT`, `RATE_LIMITED`, `INTERNAL_ERROR` — defined in
`lib/api-error.ts` (`API_ERROR_CODES`). Routes may add domain-specific codes
(e.g. `KYC_PENDING`, `SANCTIONS_BLOCKED`, `INSUFFICIENT_FUNDS`).

## Server helper

`apiError(status, code, message, details?)` in `lib/api-error.ts` builds the
envelope `NextResponse`. New and migrated routes must use it instead of
`NextResponse.json({ error: '...' })`.

## Client helper

`apiFetch()` / `ApiError` / `parseApiErrorBody()` in `lib/api-fetch.ts` are
isomorphic (client-component safe). `apiFetch` throws `ApiError` on non-2xx
and returns the decoded JSON on success. `parseApiErrorBody` also understands
the legacy `{ error: "string" }` shape and the GraphQL `{ errors: [...] }`
shape so callers can migrate incrementally.

## Exceptions

- **GraphQL gateway** (`/api/graphql`): keeps the spec-compliant
  `{ errors: [{ message, extensions }] }` array; stable codes live in
  `extensions.code` (`UNAUTHENTICATED`, `RATE_LIMITED`, `BAD_USER_INPUT`,
  `PERSISTED_QUERY_NOT_FOUND`, `FORBIDDEN`, `INTERNAL_ERROR`).
- **Inbound webhooks** (`/api/webhooks/**`): acknowledgement bodies such as
  `{ received: true }` are protocol responses, not error envelopes; failures
  still return the envelope where a JSON error is produced.

## Contract test

`tests/api-error-envelope.contract.test.ts` samples routes and asserts the
envelope on 400, 401, 404 and 409 responses.
