import { envNumber } from "./env";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Maximum number of (re)submissions a single user may make within
 * `KYC_RESUBMISSION_PERIOD_DAYS` — bounds abuse of the review queue by
 * someone repeatedly resubmitting a rejected application. Overridable via
 * `KYC_MAX_RESUBMISSIONS_PER_PERIOD`.
 */
export const MAX_RESUBMISSIONS_PER_PERIOD = envNumber(
  "KYC_MAX_RESUBMISSIONS_PER_PERIOD",
  3,
  {
    integer: true,
  },
);

export const RESUBMISSION_PERIOD_MS =
  envNumber("KYC_RESUBMISSION_PERIOD_DAYS", 30, { integer: true }) * DAY_MS;

/**
 * Whether a new submission right now would exceed the cap, given the
 * timestamps of this user's prior submissions. Only timestamps within the
 * trailing `RESUBMISSION_PERIOD_MS` window count.
 */
export function isResubmissionCapExceeded(
  priorSubmissionTimestamps: Date[],
  now: number = Date.now(),
  max: number = MAX_RESUBMISSIONS_PER_PERIOD,
  periodMs: number = RESUBMISSION_PERIOD_MS,
): boolean {
  const windowStart = now - periodMs;
  const withinWindow = priorSubmissionTimestamps.filter(
    (t) => t.getTime() >= windowStart,
  );
  return withinWindow.length >= max;
}
