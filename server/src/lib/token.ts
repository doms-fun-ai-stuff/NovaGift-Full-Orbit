import { Contract, xdr, Account, TransactionBuilder } from '@stellar/stellar-sdk';
import { Server as SorobanServer } from '@stellar/stellar-sdk/rpc';

const SOROBAN_RPC_URL = process.env.SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org';

// Cache for token decimals to avoid repeated RPC calls
const decimalsCache = new Map<string, number>();
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const cacheTimestamps = new Map<string, number>();

/**
 * Get decimals for a token from its contract
 * Implements SEP-41 standard token interface
 * @param tokenAddress - The contract address of the token
 * @returns The number of decimal places for the token
 */
export async function getTokenDecimals(tokenAddress: string): Promise<number> {
  // Check for native XLM
  if (tokenAddress === 'native' || tokenAddress === 'XLM') {
    return 7; // XLM has 7 decimal places
  }

  // Check cache
  const cacheKey = tokenAddress;
  const cachedDecimals = decimalsCache.get(cacheKey);
  const cacheTimestamp = cacheTimestamps.get(cacheKey);

  if (
    cachedDecimals !== undefined &&
    cacheTimestamp &&
    Date.now() - cacheTimestamp < CACHE_TTL_MS
  ) {
    return cachedDecimals;
  }

  try {
    // Create Soroban RPC client
    const server = new SorobanServer(SOROBAN_RPC_URL);

    // Create contract instance
    const contract = new Contract(tokenAddress);

    // Call the decimals() function on the token contract
    // This is part of the SEP-41 token interface standard
    const operation = contract.call('decimals');

    // Prepare transaction for simulation
    const account = new Account('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', '0');
    const transaction = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: process.env.NETWORK_PASSPHRASE || 'Test SDF Network ; September 2015',
    })
      .addOperation(operation)
      .setTimeout(30)
      .build();

    // Simulate the transaction to get the result
    const simulationResponse = await server.simulateTransaction(transaction);

    if (!('result' in simulationResponse) || !simulationResponse.result) {
      console.error(`Failed to simulate decimals() call for ${tokenAddress}`);
      // Fall back to default decimals
      return getDefaultDecimals(tokenAddress);
    }

    // Extract the result from the simulation
    if (simulationResponse.result?.retval) {
      const resultXdr = simulationResponse.result.retval;
      const result = xdr.ScVal.fromXDR(resultXdr.toXDR('base64'), 'base64');

      // Parse the u32 value from the result
      if (result.switch().name === 'scvU32') {
        const decimals = result.u32();

        // Cache the result
        decimalsCache.set(cacheKey, decimals);
        cacheTimestamps.set(cacheKey, Date.now());

        return decimals;
      }
    }

    console.warn(`Could not parse decimals for ${tokenAddress}, using default`);
    return getDefaultDecimals(tokenAddress);
  } catch (error) {
    console.error(`Error fetching decimals for ${tokenAddress}:`, error);
    // Fall back to default decimals
    return getDefaultDecimals(tokenAddress);
  }
}

/**
 * Get default decimals based on token type
 * This is a fallback when we can't fetch from the contract
 */
function getDefaultDecimals(tokenAddress: string): number {
  // Common Stellar testnet tokens and their typical decimals
  const knownTokens: Record<string, number> = {
    // USDC typically has 7 decimals on Stellar
    CCJZ5ZNVIQPVJHPKY3YWZ3ZXSQWMHYWC7UXMQEBIAZO5K2IA4GBHV6VB: 7, // Testnet USDC
    CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75: 18, // Testnet WETH
    // Add more known tokens as needed
  };

  if (tokenAddress in knownTokens) {
    return knownTokens[tokenAddress];
  }

  // Default to 7 decimals (Stellar standard)
  return 7;
}

/**
 * Convert a decimal string amount to scaled integer for Soroban contracts
 * @param amountStr - The decimal amount as a string (e.g., "100.5")
 * @param decimals - The number of decimal places for the token
 * @returns The scaled amount as a bigint
 */
export function toI128(amountStr: string, decimals: number = 7): bigint {
  const [whole, fractional = ''] = amountStr.split('.');
  const paddedFractional = fractional.padEnd(decimals, '0').slice(0, decimals);
  const scaledAmount = whole + paddedFractional;
  return BigInt(scaledAmount);
}

/**
 * Convert scaled integer back to decimal string
 * @param amount - The scaled amount as a bigint
 * @param decimals - The number of decimal places for the token
 * @returns The decimal amount as a string
 */
export function fromI128(amount: bigint, decimals: number = 7): string {
  const str = amount.toString();
  if (str.length <= decimals) {
    return '0.' + str.padStart(decimals, '0');
  }
  const whole = str.slice(0, -decimals);
  const fractional = str.slice(-decimals);
  // Remove trailing zeros from fractional part
  const trimmedFractional = fractional.replace(/0+$/, '');
  return trimmedFractional ? `${whole}.${trimmedFractional}` : whole;
}

/**
 * Clear the decimals cache
 * Useful for testing or when token contracts are updated
 */
export function clearDecimalsCache(): void {
  decimalsCache.clear();
  cacheTimestamps.clear();
}
