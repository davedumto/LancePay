import { logError } from "@/lib/logger";
import { AssetBalance } from "./stellar";
import { sharedCache } from "./shared-cache";
import { COINGECKO_IDS, PROXY_ASSETS } from "./pricing-config";

/**
 * Where a price comes from:
 * - `live`: quoted by CoinGecko for the asset itself
 * - `proxy`: the live price of the underlying asset (see PROXY_ASSETS)
 * - `unpriced`: no price is available, either because the asset has no source
 *   or because the source did not answer
 */
export type PriceSource = "live" | "proxy" | "unpriced";

export interface AssetPrice {
    /** Null when the asset is unpriced. Never treat null as zero. */
    price: number | null;
    change24h?: number;
    currency: string;
    source: PriceSource;
    unpriced: boolean;
    /** True when the price is derived, so the UI must label it as an estimate. */
    isEstimate: boolean;
    /** Underlying asset code, for proxy prices. */
    proxyFor?: string;
}

export interface PortfolioValue {
    /** Sum over priced assets only. */
    total: number;
    currency: string;
    /** True when any part of the total uses an estimated price. */
    isEstimate: boolean;
    estimatedAssets: string[];
    /** Codes of held assets that are missing from the total. */
    unpricedAssets: string[];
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
        ids: Array.from(new Set(Object.values(COINGECKO_IDS))).join(","),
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


export function unpricedAsset(currency: string = "USD"): AssetPrice {
    return { price: null, currency, source: "unpriced", unpriced: true, isEstimate: false };
}

/** Own-key lookup, so an asset called "constructor" does not resolve. */
function lookup(map: Readonly<Record<string, string>>, code: string): string | undefined {
    return Object.hasOwn(map, code) ? map[code] : undefined;
}

/**
 * Get prices for multiple assets in a single batch. Every requested code gets
 * an entry; those without a usable price are flagged as unpriced.
 * @param assets Array of { code, issuer }
 * @param currency Target currency (default USD)
 */
export async function getAssetPrices(
    assets: { code: string; issuer?: string }[],
    currency: string = "USD"
): Promise<Record<string, AssetPrice>> {
    const results: Record<string, AssetPrice> = {};
    const sources: Record<string, { id: string; proxyFor?: string }> = {};

    // 1. Resolve IDs
    for (const { code } of assets) {
        results[code] = unpricedAsset(currency);
        const proxyFor = lookup(PROXY_ASSETS, code);
        const id = lookup(COINGECKO_IDS, proxyFor ?? code);
        if (id) sources[code] = { id, proxyFor };
    }

    // 2. Fetch from CoinGecko (cached) and map results back
    const entries = Object.entries(sources);
    if (entries.length > 0) {
        const targetCurrency = currency.toLowerCase();
        const data = await getCoinGeckoPrices(targetCurrency);

        for (const [code, { id, proxyFor }] of entries) {
            const entry = data?.[id];
            const price = entry?.[targetCurrency];
            if (typeof price !== "number" || !Number.isFinite(price)) continue;

            const change24h = entry?.[`${targetCurrency}_24h_change`];
            results[code] = {
                price,
                ...(typeof change24h === "number" ? { change24h } : {}),
                currency,
                source: proxyFor ? "proxy" : "live",
                unpriced: false,
                isEstimate: Boolean(proxyFor),
                ...(proxyFor ? { proxyFor } : {}),
            };
        }
    }

    return results;
}

/**
 * Get the current price for an asset in the preferred currency (default USD)
 * @param code Asset code
 * @param issuer Asset issuer
 * @param currency Target currency (only USD supported for now)
 * @returns AssetPrice, with a null price when the asset is unpriced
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
 * @returns Total value in USD, with the assets that are estimated or left out
 */
export async function calculatePortfolioValue(
    balances: AssetBalance[]
): Promise<PortfolioValue> {
    // Skip liquidity pool shares for now
    const holdings = balances
        .filter((balance) => balance.asset_type !== "liquidity_pool_shares")
        .map((balance) => ({
            code: balance.asset_code || "XLM",
            issuer: balance.asset_issuer,
            amount: parseFloat(balance.balance),
        }));

    const prices = await getAssetPrices(holdings);
    const estimated = new Set<string>();
    const unpriced = new Set<string>();
    let total = 0;

    for (const { code, amount } of holdings) {
        // An empty trustline does not affect the total either way.
        if (!(amount > 0)) continue;

        const { price, isEstimate } = prices[code];
        if (price === null) {
            unpriced.add(code);
            continue;
        }
        if (isEstimate) estimated.add(code);
        total += amount * price;
    }

    return {
        total,
        currency: "USD",
        isEstimate: estimated.size > 0,
        estimatedAssets: [...estimated],
        unpricedAssets: [...unpriced],
    };
}
