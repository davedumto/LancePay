import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthTokenForProvisioning } from '@/lib/auth'
import { getAccountBalance } from '@/lib/stellar'
import { resolveAssetMetadata } from '@/lib/assets'
import { getAssetPrices, unpricedAsset } from '@/lib/pricing'
import { logger } from '@/lib/logger'

export async function GET(request: NextRequest) {
  try {
    const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
    if (!authToken) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const claims = await verifyAuthTokenForProvisioning(authToken)
    if (!claims) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    // Find or create user
    let user = await prisma.user.findUnique({
      where: { privyId: claims.userId },
      include: { wallet: true },
    })

    if (!user) {
      const email = (claims as any).email || `${claims.userId}@privy.local`
      user = await prisma.user.create({
        data: { privyId: claims.userId, email },
        include: { wallet: true },
      })
    }

    if (!user.wallet) {
      return NextResponse.json({
        totalValue: 0,
        currency: 'USD',
        address: null,
        assets: []
      })
    }

    const balances = await getAccountBalance(user.wallet.address)

    // Enrich balances with metadata and price - BATCH FETCHING
    const assetsToFetch = balances.map(b => ({
      code: b.asset_code || 'XLM',
      issuer: b.asset_issuer
    }));

    // Fetch all prices in one go to avoid N+1
    const prices = await getAssetPrices(assetsToFetch);

    const assets = balances.map((b) => {
      const code = b.asset_code || 'XLM';
      const issuer = b.asset_issuer;
      const metadata = resolveAssetMetadata(code, issuer);
      // An asset without a price has no value to report; null is not zero.
      const priceData = prices[code] ?? unpricedAsset();
      const value = priceData.price === null ? null : parseFloat(b.balance) * priceData.price;

      return {
        code,
        issuer,
        balance: b.balance,
        value,
        price: priceData.price,
        priceSource: priceData.source,
        unpriced: priceData.unpriced,
        isEstimate: priceData.isEstimate,
        metadata
      };
    });

    // Unpriced assets are left out of the total and listed in unpricedAssets.
    const totalValue = assets.reduce((acc, curr) => acc + (curr.value ?? 0), 0);
    const held = assets.filter((asset) => parseFloat(asset.balance) > 0);

    // Legacy support for older clients/components if needed during migration
    // We can remove this once frontend is fully updated, but it helps prevent immediate crashes
    // if something assumes top-level keys.
    const usdcAsset = assets.find(a => a.code === 'USDC');
    const xlmAsset = assets.find(a => a.code === 'XLM');

    const usdAmount = usdcAsset ? parseFloat(usdcAsset.balance) : 0;

    // Get exchange rate
    const { getUsdToNgnRate } = await import('@/lib/exchange-rate');
    const { rate: exchangeRate } = await getUsdToNgnRate();
    const ngnAmount = usdAmount * exchangeRate;

    const pendingByCurrency = await prisma.invoice.groupBy({
      by: ['currency'],
      where: { userId: user.id, status: 'pending' },
      _sum: { amount: true },
    })

    const pendingInvoicesUsd = pendingByCurrency.find((row) => row.currency === 'USD')

    // XLM reserve (Stellar base reserve is 1 XLM + 0.5 XLM per trustline/entry)
    // Default is ~1.5 XLM for a typical account with USDC trustline
    const xlmReserve = 1.5

    return NextResponse.json({

      available: { amount: usdAmount, currency: 'USD', display: `$${usdAmount.toFixed(2)}` },
      localEquivalent: { amount: ngnAmount, currency: 'NGN', display: `₦${ngnAmount.toLocaleString()}`, rate: exchangeRate },
      pending: {
        amount: Number(pendingInvoicesUsd?._sum.amount || 0),
        currency: 'USD',
      },
      pendingByCurrency: pendingByCurrency.map((row) => ({
        currency: row.currency,
        amount: Number(row._sum.amount || 0),
      })),
      xlmReserve,
      usd: usdcAsset?.balance || '0',
      xlm: xlmAsset?.balance || '0',
      address: user.wallet.address,
      totalValue,
      totalValueIsEstimate: held.some((asset) => asset.isEstimate),
      unpricedAssets: held.filter((asset) => asset.unpriced).map((asset) => asset.code),
      assets,
    })
  } catch (error) {
    logger.error({ err: error }, 'Balance GET error:')
    return NextResponse.json({ error: 'Failed to get balance' }, { status: 500 })
  }
}

