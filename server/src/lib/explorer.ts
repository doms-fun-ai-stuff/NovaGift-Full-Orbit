/**
 * Stellar Explorer utility for generating transaction and account links
 */

import { env } from '../config/env.js';

/**
 * Generate explorer URLs for different network entities
 */
class StellarExplorer {
  private baseUrl: string;

  constructor() {
    // Use testnet explorer if we're on the test network
    const isTestnet = env.NETWORK_PASSPHRASE.includes('Test');
    this.baseUrl = isTestnet
      ? 'https://stellar.expert/explorer/testnet'
      : 'https://stellar.expert/explorer/public';
  }

  /**
   * Generate transaction explorer URL
   */
  tx(hash: string): string {
    return `${this.baseUrl}/tx/${hash}`;
  }

  /**
   * Generate account explorer URL
   */
  account(address: string): string {
    return `${this.baseUrl}/account/${address}`;
  }

  /**
   * Generate operation explorer URL
   */
  op(id: string): string {
    return `${this.baseUrl}/op/${id}`;
  }

  /**
   * Generate ledger explorer URL
   */
  ledger(sequence: number): string {
    return `${this.baseUrl}/ledger/${sequence}`;
  }

  /**
   * Generate asset explorer URL
   */
  asset(code: string, issuer?: string): string {
    if (code === 'XLM' || !issuer) {
      return `${this.baseUrl}/asset/native`;
    }
    return `${this.baseUrl}/asset/${code}-${issuer}`;
  }

  /**
   * Generate contract explorer URL
   */
  contract(id: string): string {
    return `${this.baseUrl}/contract/${id}`;
  }
}

// Export singleton instance
export const expert = new StellarExplorer();
