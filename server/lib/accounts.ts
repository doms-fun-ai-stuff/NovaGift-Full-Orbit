import { Account } from '@stellar/stellar-sdk';
import { Server } from '@stellar/stellar-sdk/rpc';

/**
 * Get account or return a mock account for unfunded recipients
 * This allows building transactions for accounts that don't exist yet
 * @param server - The Soroban server instance
 * @param publicKey - The public key to get account for
 * @returns Promise<Account> - Real account or mock account with sequence 0
 */
export async function getAccountOrMock(server: Server, publicKey: string): Promise<Account> {
  try {
    return await server.getAccount(publicKey);
  } catch (error: any) {
    if (error?.response?.status === 404) {
      // Return a mock account with sequence "0" for unfunded accounts
      // This allows transaction building to proceed
      console.log(`Account ${publicKey} not found, creating mock account for transaction building`);
      return new Account(publicKey, '0');
    }
    throw error;
  }
}
