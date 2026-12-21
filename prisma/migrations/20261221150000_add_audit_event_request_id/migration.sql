-- AuditEvent gains a requestId column so every new entry can be correlated
-- with request/server logs. Nullable: existing rows predate this column and
-- have no request id to backfill; every row logAuditEvent() writes from now
-- on always supplies one.
ALTER TABLE "AuditEvent" ADD COLUMN "requestId" VARCHAR(128);

-- Replace the standalone eventType index with a composite (eventType,
-- createdAt) index: the common query pattern is "all events of action X
-- within a date range", which this satisfies directly instead of requiring
-- a separate sort.
DROP INDEX IF EXISTS "AuditEvent_eventType_idx";
CREATE INDEX "AuditEvent_eventType_createdAt_idx" ON "AuditEvent"("eventType", "createdAt");
