import { logError } from "@/lib/logger";
import { AssetBalance } from "./stellar";
import { sharedCache } from "./shared-cache";

export interface AssetPrice {
    price: number;
    change24h?: number;
    currency: string;
}

const COINGECKO_PUBLIC_API_URL = "https://api.coingecko.com/api/v3";
const COINGECKO_PRO_API_URL = "https://pro-api.coingecko.com/api/v3";

/** How long a fetched price set is served without contacting CoinGecko. */
export const PRICE_CACHE_TTL_MS = 60_000;
/** How long an expired price set may still be served while CoinGecko fails. */
export const PRICE_STALE_TTL_MS = 60 * 60_000;
/** How long to leave CoinGecko alone after a failed refresh. */
export const PRICE_FAILURE_COOLDOWN_MS = 15_000;
/** Upper bound on one CoinGecko request, so it cannot stall a balance response. */
export const PRICE_REQUEST_TIMEOUT_MS = 3_000;

// Map Stellar asset codes to CoinGecko IDs
const ASSET_ID_MAP: Record<string, string> = {
    "XLM": "stellar",
    "USDC": "usd-coin",
    "AQUA": "aquarius",
    "yXLM": "stellar", // Using XLM price as proxy
    "YUSDC": "usd-coin",
    "BTC": "bitcoin",
    "ETH": "ethereum",

};

// Fallback prices for things not on CoinGecko or stablecoins we want to force
const FALLBACK_PRICES: Record<string, number> = {
    "ARST": 0.001, 
    "BRL": 0.18,   
    "GHS": 0.08,   
    "KES": 0.007,  
};

type CoinGeckoPrices = Record<string, Record<string, number | null> | undefined>;

interface CachedPrices {
    data: CoinGeckoPrices;
    fetchedAt: number;
}

const inFlightRefreshes = new Map<string, Promise<CoinGeckoPrices | null>>();

/**
 * Resolve and validate the CoinGecko base URL and auth header from env.
 * @throws Error when the configured URL is unusable
 */
function getCoinGeckoConfig(): { baseUrl: string; headers: Record<string, string> } {
    const apiKey = process.env.COINGECKO_PRO_API_KEY?.trim();
    const configuredUrl = process.env.COINGECKO_API_URL?.trim();
    const rawUrl = configuredUrl || (apiKey ? COINGECKO_PRO_API_URL : COINGECKO_PUBLIC_API_URL);

    let url: URL;
    try {
        url = new URL(rawUrl);
    } catch {
        throw new Error("COINGECKO_API_URL is not a valid URL");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new Error("COINGECKO_API_URL must be an http(s) URL");
    }
    if (apiKey && url.protocol !== "https:") {
        throw new Error("COINGECKO_API_URL must use https when COINGECKO_PRO_API_KEY is set");
    }
    if (apiKey && url.hostname === "api.coingecko.com") {
        throw new Error(
            `COINGECKO_PRO_API_KEY is not accepted by ${url.hostname}; set COINGECKO_API_URL to ${COINGECKO_PRO_API_URL}`
        );
    }

    return {
        baseUrl: rawUrl.replace(/\/+$/, ""),
        headers: apiKey ? { "x-cg-pro-api-key": apiKey } : {},
    };
}

/**
 * Fetch every mapped asset in one request, so assets looked up separately
 * still share a single upstream call per refresh.
 */
async function requestCoinGeckoPrices(targetCurrency: string): Promise<CoinGeckoPrices> {
    const { baseUrl, headers } = getCoinGeckoConfig();
    const params = new URLSearchParams({
        ids: Array.from(new Set(Object.values(ASSET_ID_MAP))).join(","),
        vs_currencies: targetCurrency,
        include_24hr_change: "true",
    });

    const response = await fetch(`${baseUrl}/simple/price?${params}`, {
        headers,
        signal: AbortSignal.timeout(PRICE_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
        throw new Error(`CoinGecko API error: ${response.status} ${response.statusText}`);
    }

    const data: unknown = await response.json();
    if (!data || typeof data !== "object") {
        throw new Error("CoinGecko API returned an unexpected response");
    }
    return data as CoinGeckoPrices;
}

/**
 * Get CoinGecko prices through the shared cache. When a refresh fails, the
 * last known prices are served until PRICE_STALE_TTL_MS has passed.
 * @returns prices by CoinGecko ID, or null when none are available
 */
async function getCoinGeckoPrices(targetCurrency: string): Promise<CoinGeckoPrices | null> {
    const cacheKey = `pricing:coingecko:${targetCurrency}`;
    const cooldownKey = `${cacheKey}:cooldown`;

    const cached = sharedCache.get<CachedPrices>(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < PRICE_CACHE_TTL_MS) return cached.data;
    if (sharedCache.has(cooldownKey)) return cached?.data ?? null;

    const inFlight = inFlightRefreshes.get(targetCurrency);
    if (inFlight) return inFlight;

    const refresh = requestCoinGeckoPrices(targetCurrency)
        .then((data) => {
            sharedCache.set<CachedPrices>(cacheKey, { data, fetchedAt: Date.now() }, PRICE_STALE_TTL_MS);
            return data;
        })
        .catch((error: unknown) => {
            logError(error, { context: "Error fetching prices from CoinGecko:" });
            sharedCache.set(cooldownKey, true, PRICE_FAILURE_COOLDOWN_MS);
            return cached?.data ?? null;
        })
        .finally(() => inFlightRefreshes.delete(targetCurrency));

    inFlightRefreshes.set(targetCurrency, refresh);
    return refresh;
}

/**
 * Get prices for multiple assets in a single batch
 * @param assets Array of { code, issuer }
 * @param currency Target currency (default USD)
 */
export async function getAssetPrices(
    assets: { code: string; issuer?: string }[],
    currency: string = "USD"
): Promise<Record<string, AssetPrice>> {
    const results: Record<string, AssetPrice> = {};
    const codeToId: Record<string, string> = {};

    // 1. Resolve IDs
    for (const asset of assets) {
        const code = asset.code;
        // Check map
        if (ASSET_ID_MAP[code]) {
            codeToId[code] = ASSET_ID_MAP[code];
        } else if (code === 'USDC') {
            // Redundant safety, technically covered by map/fallback usually
            results[code] = { price: 1.0, currency, change24h: 0 };
        } else {
            // Fallback or 0
            results[code] = {
                price: FALLBACK_PRICES[code] || 0,
                currency,
                change24h: 0
            };
        }
    }

    // 2. Fetch from CoinGecko (cached) and map results back
    if (Object.keys(codeToId).length > 0) {
        const targetCurrency = currency.toLowerCase();
        const data = await getCoinGeckoPrices(targetCurrency);

        for (const [code, id] of Object.entries(codeToId)) {
            const entry = data?.[id];
            if (entry) {
                results[code] = {
                    price: entry[targetCurrency] || 0,
                    change24h: entry[`${targetCurrency}_24h_change`] || 0,
                    currency
                };
            }
        }
    }

    return results;
}

/**
 * Get the current price for an asset in the preferred currency (default USD)
 * @param code Asset code
 * @param issuer Asset issuer
 * @param currency Target currency (only USD supported for now)
 * @returns AssetPrice
 */
export async function getAssetPrice(
    code: string,
    issuer: string | undefined,
    currency: string = "USD"
): Promise<AssetPrice> {
    const prices = await getAssetPrices([{ code, issuer }], currency);
    return prices[code];
}

/**
 * Calculate the total value of a portfolio
 * @param balances List of asset balances
 * @returns Total value in USD
 */
export async function calculatePortfolioValue(
    balances: AssetBalance[]
): Promise<number> {
    let total = 0;

    for (const balance of balances) {
        // Skip liquidity pool shares for now
        if (balance.asset_type === 'liquidity_pool_shares') continue;

        const code = balance.asset_code || 'XLM';
        const amount = parseFloat(balance.balance);

        const priceData = await getAssetPrice(code, balance.asset_issuer);
        total += amount * priceData.price;
    }

    return total;
}
