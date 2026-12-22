# Fee Reference

One source of truth for every fee number: `lib/fees.config.json`, surfaced
through `lib/fees.ts` (provider quotes) and `lib/fee-rates.ts` (report
estimates). Do not redeclare fee constants in routes, scripts, or docs.

## Provider fees (passed through to the user)

Quoted end-to-end by `quoteFees()` in `lib/fees.ts`; documented example in
`docs/FEE_QUOTE_API.md`.

| Leg | Percentage | Fixed (USD) |
| --- | ---------- | ----------- |
| On-ramp (MoonPay/Transak card top-up) | 3.5% | $0.50 |
| Off-ramp (Yellow Card bank payout) | 1.5% | $0.25 |
| Stellar network | — | ~$0.00001 (dynamic via Horizon) |

These are **provider** fees — LancePay does not keep them. A $100 top-up
followed by a full off-ramp yields roughly $94.31 USDC → ~₦150,896 at a
₦1,600/USD rate (see the worked example in `docs/FEE_QUOTE_API.md`).

## Platform fees (LancePay margin — report estimates)

The P&L report (`docs/FINANCE_PL_API.md`) estimates platform revenue as:

| Fee type | Rate | Applied to |
| -------- | ---- | ---------- |
| Platform fee | 0.5% (`platformFeeRate`) | Each income transaction |
| Withdrawal fee | 0.5% (`withdrawalFeeRate`) | Each withdrawal |

`Transaction` rows do not record fee columns, so these are **estimates**,
not amounts actually charged per transaction. They can be overridden at
runtime via `REPORT_PLATFORM_FEE_RATE` / `REPORT_WITHDRAWAL_FEE_RATE`.

### Relationship between report fees and quote fees

They measure different things and must not be interchanged:

- `quoteFees()` / `PROVIDER_FEES` = what the **user pays** to move money
  (card → USDC → NGN bank). Dominated by the 3.5% + $0.50 on-ramp and
  1.5% + $0.25 off-ramp provider fees.
- `PLATFORM_FEE_RATE` / `WITHDRAWAL_FEE_RATE` = LancePay's **own margin**,
  used only for internal P&L reporting until per-transaction fee columns
  exist.

Marketing copy must quote the provider-fee-inclusive end-to-end cost, not
the platform margin alone — see the corrected claim in `README.md`.
