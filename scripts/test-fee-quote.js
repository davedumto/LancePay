/**
 * Fee Quote Calculation & Breakdown Simulation Script
 *
 * Simulates on-ramp, Stellar network, and off-ramp fee calculation
 * logic and verifies net received USDC and effective NGN exchange rate.
 *
 * Fee constants come from lib/fees.config.json — the single source of
 * truth shared with lib/fees.ts (quoteFees) and lib/fee-rates.ts.
 *
 * Usage: node scripts/test-fee-quote.js
 */

const { onRamp, offRamp, defaultNetworkFeeUsd } = require('../lib/fees.config.json');

const FEE_CONFIG = {
  onRamp: {
    percentageFee: onRamp.percentageFee,
    fixedFee: onRamp.fixedFeeUsd,
  },
  offRamp: {
    percentageFee: offRamp.percentageFee,
    fixedFee: offRamp.fixedFeeUsd,
  },
};

function calculateFees(usdAmount, exchangeRate, stellarBaseFee = defaultNetworkFeeUsd) {
  // Step 1: Calculate on-ramp fee
  const onRampFee = (usdAmount * FEE_CONFIG.onRamp.percentageFee) + FEE_CONFIG.onRamp.fixedFee;

  // Step 2: Network fee (Stellar)
  const networkFee = stellarBaseFee;

  // Step 3: Calculate net USDC after on-ramp and network fees
  const netUsdc = usdAmount - onRampFee - networkFee;

  // Step 4: Calculate off-ramp fee
  const offRampFee = (netUsdc * FEE_CONFIG.offRamp.percentageFee) + FEE_CONFIG.offRamp.fixedFee;

  // Step 5: Final USDC after all fees
  const finalUsdc = netUsdc - offRampFee;

  // Step 6: Convert to NGN
  const finalNgnValue = finalUsdc * exchangeRate;

  // Step 7: Calculate effective rate
  const effectiveRate = finalNgnValue / usdAmount;

  return {
    netUsdcValue: parseFloat(finalUsdc.toFixed(2)),
    finalNgnValue: parseFloat(finalNgnValue.toFixed(2)),
    feeBreakdown: {
      onRamp: parseFloat(onRampFee.toFixed(2)),
      network: parseFloat(networkFee.toFixed(2)),
      offRamp: parseFloat(offRampFee.toFixed(2)),
    },
    effectiveRate: parseFloat(effectiveRate.toFixed(2)),
  };
}

// Test scenarios
console.log("=== Fee Quote Calculator Tests ===\n");

// Test 1: Basic Quote for $100
console.log("Test 1: $100 USD");
const test1 = calculateFees(100, 1600);
console.log(JSON.stringify(test1, null, 2));

// Test 2: Large Quote for $10,000
console.log("\nTest 2: $10,000 USD");
const test2 = calculateFees(10000, 1600);
console.log(JSON.stringify(test2, null, 2));

console.log("\n=== Fee Quote Calculation Complete ===");
