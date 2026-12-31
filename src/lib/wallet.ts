/**
 * @deprecated This file contains legacy Freighter-only wallet utilities.
 *
 * **Migration Guide:**
 * - For React components: Use `useWallet` hook from `@/hooks/useWallet`
 * - For address formatting: Use `formatAddress` from `@/lib/utils/address`
 * - For contract addresses: Import from `@/config/stellar`
 *
 * Only debug pages (CreateMVP, TestEnvelope) should use this file.
 * All production code should use the modern wallet kit.
 */

import * as Freighter from '@stellar/freighter-api';

// Network configuration
export const NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
export const RPC_URL = 'https://soroban-testnet.stellar.org';

// Types
export interface WalletConnection {
  publicKey: string;
  connected: boolean;
  error?: string;
}

// Extend window interface for Freighter
interface FreighterAPI {
  requestAccess?: () => Promise<{ address?: string; error?: string }>;
  signTransaction?: (
    xdr: string,
    options?: { networkPassphrase?: string }
  ) => Promise<{ signedTxXdr?: string; error?: string }>;
  isConnected?: () => Promise<{ isConnected: boolean }>;
  getAddress?: () => Promise<{ address: string }>;
}

declare global {
  interface Window {
    freighter?: FreighterAPI;
  }
}

// Check if Freighter is installed
export function detectFreighter(): boolean {
  if (typeof window === 'undefined') {
    console.log('Window is undefined (SSR)');
    return false;
  }

  try {
    // Check multiple ways Freighter might be available
    const hasFreighterWindow = 'freighter' in window && window.freighter !== undefined;
    const hasFreighterApi = typeof Freighter !== 'undefined';

    console.log('Freighter detection:', {
      windowFreighter: window.freighter,
      hasFreighterWindow,
      hasFreighterApi,
      freighterKeys: window.freighter ? Object.keys(window.freighter) : [],
      freighterApiKeys: Freighter ? Object.keys(Freighter) : [],
    });

    // Return true if either method detects Freighter
    return hasFreighterWindow || hasFreighterApi;
  } catch (error) {
    console.error('Error detecting Freighter:', error);
    return false;
  }
}

// Alias for compatibility
export const isFreighterInstalled = detectFreighter;

// Connect to Freighter wallet
export async function connect(): Promise<WalletConnection> {
  try {
    console.log('🔗 Attempting to connect wallet...');

    // Direct Freighter API check and call
    console.log('🔍 Direct API test:', {
      freighterImported: !!Freighter,
      requestAccessExists: typeof Freighter?.requestAccess === 'function',
    });

    if (!Freighter || typeof Freighter.requestAccess !== 'function') {
      console.log('❌ Freighter API not available');
      throw new Error(
        'Freighter wallet extension not found. Please install Freighter and refresh the page.'
      );
    }

    console.log('✅ Calling Freighter.requestAccess() directly...');
    const result = await Freighter.requestAccess();
    console.log('📋 Raw Freighter response:', JSON.stringify(result, null, 2));

    // Handle different response formats
    if (result?.address) {
      console.log('🎉 Successfully connected with address:', result.address);
      return { publicKey: result.address, connected: true };
    }

    if (result?.error) {
      console.log('⚠️ Freighter returned error:', result.error);
      throw new Error(`Freighter error: ${result.error}`);
    }

    // Handle case where result is empty or user cancelled
    console.log('❌ No address received - user likely cancelled or Freighter is locked');
    throw new Error('Connection cancelled. Please unlock Freighter and try again.');
  } catch (error) {
    console.error('💥 Failed to connect wallet:', error);

    // Return more specific error messages
    if (error instanceof Error) {
      if (error.message.includes('User rejected')) {
        return { publicKey: '', connected: false, error: 'Connection rejected by user' };
      }
      if (error.message.includes('not found') || error.message.includes('undefined')) {
        return { publicKey: '', connected: false, error: 'Freighter wallet not installed' };
      }
    }

    const errorMessage = error instanceof Error ? error.message : 'Unknown connection error';
    return {
      publicKey: '',
      connected: false,
      error: errorMessage,
    };
  }
}

// Disconnect wallet
export async function disconnect(): Promise<boolean> {
  try {
    // Clear stored wallet data
    localStorage.removeItem('wallet_address');
    localStorage.removeItem('wallet_connected');
    return true;
  } catch (error) {
    console.error('Failed to disconnect:', error);
    return false;
  }
}

// Legacy functions for compatibility
export async function ensureFreighter(_networkPassphrase?: string): Promise<string> {
  const result = await Freighter.isConnected();
  if (!result.isConnected) {
    const connection = await connect();
    if (!connection.connected) {
      throw new Error(connection.error || 'Failed to connect');
    }
    return connection.publicKey;
  }
  const publicKey = await Freighter.getAddress();
  return publicKey.address;
}

export async function connectWallet(): Promise<string> {
  const connection = await connect();
  return connection.publicKey;
}

export async function signXDR(xdr: string, networkPassphrase: string) {
  return await Freighter.signTransaction(xdr, { networkPassphrase });
}

// Additional compatibility exports for TestEnvelope and CreateMVP
export const signXdrWithFreighter = signXDR;

// Check if Freighter is connected (returns boolean)
export async function isFreighterConnected(): Promise<boolean> {
  try {
    const result = await Freighter.isConnected();
    return result.isConnected || false;
  } catch {
    return false;
  }
}

export const isFreighterAvailable = detectFreighter;

/**
 * @deprecated Use formatAddress from @/lib/utils/address instead
 */
export const formatAddress = (address: string): string => {
  if (!address || address.length < 10) return address;
  return `${address.slice(0, 4)}...${address.slice(-4)}`;
};

