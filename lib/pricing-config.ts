// Static configuration for lib/pricing.ts.
//
// This file holds no prices. It only says where a price comes from, and every
// retained mapping was last reviewed on PRICING_CONFIG_AS_OF. An asset that is
// in neither map has no real price source and is reported as unpriced: never
// add a hardcoded number here to make one show a value.

/** Date (YYYY-MM-DD) the mappings below were last reviewed. Update it with them. */
export const PRICING_CONFIG_AS_OF = '2026-12-17'

/** Asset codes CoinGecko quotes directly, mapped to their CoinGecko id. */
export const COINGECKO_IDS: Readonly<Record<string, string>> = {
    "XLM": "stellar",
    "USDC": "usd-coin",
    "AQUA": "aquarius",
    "BTC": "bitcoin",
    "ETH": "ethereum",
};

/**
 * Assets without a quote of their own, valued at the live price of the asset
 * they wrap. Yield-bearing wrappers drift from their underlying, so a price
 * obtained this way is always flagged as an estimate.
 */
export const PROXY_ASSETS: Readonly<Record<string, string>> = {
    "yXLM": "XLM",
    "YUSDC": "USDC",
};
