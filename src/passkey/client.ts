// Passkey-kit integration for NovaGift
// Reference: https://github.com/kalepail/passkey-kit

import { PasskeyKit } from 'passkey-kit';
import { SOROBAN_RPC_URL, NETWORK_PASSPHRASE } from '../config/stellar';

// Only initialize if passkeys are enabled
const isPasskeyEnabled = import.meta.env.VITE_ENABLE_PASSKEYS === 'true';

export const pk = isPasskeyEnabled
  ? new PasskeyKit({
      rpcUrl: SOROBAN_RPC_URL,
      networkPassphrase: NETWORK_PASSPHRASE,
      factoryContractId: import.meta.env.VITE_PASSKEY_FACTORY_ID || '',
    })
  : null;

export interface PasskeyWallet {
  keyId: string;
  address: string;
  contractId?: string;
}

export interface PasskeySignResult {
  signedTxXdr: string;
  success: boolean;
  error?: string;
}

/**
 * Ensure or create a passkey wallet for the current user
 * @returns Wallet details including keyId and Stellar address
 */
export async function ensurePasskeyWallet(): Promise<PasskeyWallet> {
  if (!pk) {
    throw new Error('Passkey support is not enabled');
  }

  try {
    // Try to connect to existing wallet first
    try {
      const result = await pk.connectWallet({});
      // Convert Uint8Array to base64 using browser-native APIs
      const keyIdStr = btoa(String.fromCharCode(...new Uint8Array(result.keyId)));

      return {
        keyId: keyIdStr,
        address: result.contractId,
        contractId: result.contractId,
      };
    } catch {
      // If no existing wallet, create a new one
      console.log('No existing wallet found, creating new one...');
      const result = await pk.createWallet('NovaGift User', 'user@novagift.xyz');
      // Convert Uint8Array to base64 using browser-native APIs
      const keyIdStr = btoa(String.fromCharCode(...new Uint8Array(result.keyId)));

      return {
        keyId: keyIdStr,
        address: result.contractId,
        contractId: result.contractId,
      };
    }
  } catch (error) {
    console.error('Failed to ensure passkey wallet:', error);
    throw new Error(
      error instanceof Error ? error.message : 'Failed to create/retrieve passkey wallet'
    );
  }
}

/**
 * Sign a transaction XDR with passkey
 * @param xdr - Transaction XDR to sign
 * @param keyId - Key ID from the passkey wallet
 * @returns Signed XDR
 */
export async function signWithPasskey(xdr: string, keyId: string): Promise<string> {
  if (!pk) {
    throw new Error('Passkey support is not enabled');
  }

  try {
    // Convert base64 keyId back to Uint8Array using browser-native APIs
    const keyIdBytes =
      typeof keyId === 'string' ? Uint8Array.from(atob(keyId), (c) => c.charCodeAt(0)) : keyId;

    // Use the correct API method: sign() instead of signTx()
    const signedXdr = await pk.sign(xdr, { keyId: keyIdBytes });

    if (!signedXdr) {
      throw new Error('Failed to sign transaction with passkey');
    }

    return signedXdr;
  } catch (error) {
    console.error('Failed to sign with passkey:', error);
    throw new Error(error instanceof Error ? error.message : 'Failed to sign transaction');
  }
}

/**
 * Check if passkey support is enabled
 */
export function isPasskeySupported(): boolean {
  return isPasskeyEnabled && pk !== null;
}

/**
 * Helper to claim an envelope using passkey
 * @param envelopeXdr - The envelope claim transaction XDR
 * @returns Result of the claim operation
 */
export async function claimWithPasskey(envelopeXdr: string): Promise<PasskeySignResult> {
  if (!isPasskeySupported()) {
    return {
      signedTxXdr: '',
      success: false,
      error: 'Passkey support is not enabled',
    };
  }

  try {
    // Ensure wallet exists
    const wallet = await ensurePasskeyWallet();

    // Call backend to handle the claim
    const response = await fetch('/api/passkey/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        xdr: envelopeXdr,
        keyId: wallet.keyId,
      }),
    });

    const result = await response.json();

    if (!response.ok) {
      return {
        signedTxXdr: '',
        success: false,
        error: result.error || 'Failed to claim with passkey',
      };
    }

    return {
      signedTxXdr: result.signedXdr || '',
      success: true,
    };
  } catch (error) {
    console.error('Passkey claim failed:', error);
    return {
      signedTxXdr: '',
      success: false,
      error: error instanceof Error ? error.message : 'Passkey claim failed',
    };
  }
}
