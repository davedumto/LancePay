import { logger, logError } from "@/lib/logger";
import { AssetBalance } from "./stellar";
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

const COINGECKO_API_URL = process.env.COINGECKO_API_URL;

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

    // 2. Fetch from CoinGecko
    const entries = Object.entries(sources);
    if (entries.length > 0) {
        try {
            const uniqueIds = Array.from(new Set(entries.map(([, source]) => source.id))).join(",");
            const targetCurrency = currency.toLowerCase();

            const response = await fetch(
                `${COINGECKO_API_URL}/simple/price?ids=${uniqueIds}&vs_currencies=${targetCurrency}&include_24hr_change=true`
            );

            if (!response.ok) {
                logger.error("CoinGecko API error:", response.statusText);
            } else {
                const data = await response.json();

                // 3. Map results back
                for (const [code, { id, proxyFor }] of entries) {
                    const price = data[id]?.[targetCurrency];
                    if (typeof price !== "number" || !Number.isFinite(price)) continue;

                    const change24h = data[id][`${targetCurrency}_24h_change`];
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
        } catch (error) {
            logError(error, { context: "Error fetching prices from CoinGecko:" });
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
