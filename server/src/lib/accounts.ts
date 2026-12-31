import { Account, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { getSorobanServer } from './stellar.js';
import { logger } from './log.js';
import { config } from '../config.js';

/**
 * Check if a Stellar account exists on the network
 * @param publicKey - The public key to check
 * @returns Promise<boolean> - true if account exists, false otherwise
 */
export async function accountExists(publicKey: string): Promise<boolean> {
  try {
    const server = getSorobanServer();
    await server.getAccount(publicKey);
    return true;
  } catch (error: any) {
    if (error?.response?.status === 404) {
      return false;
    }
    // Re-throw if it's not a 404 (account not found) error
    throw error;
  }
}

/**
 * Get account or return a mock account for unfunded recipients
 * This allows building transactions for accounts that don't exist yet
 * @param publicKey - The public key to get account for
 * @returns Promise<Account> - Real account or mock account with sequence 0
 */
export async function getAccountOrMock(publicKey: string): Promise<Account> {
  try {
    const server = getSorobanServer();
    return await server.getAccount(publicKey);
  } catch (error: any) {
    if (error?.response?.status === 404) {
      // Return a mock account with sequence "0" for unfunded accounts
      // This allows transaction building to proceed
      logger.info(
        { publicKey },
        'Account not found, creating mock account for transaction building'
      );
      return new Account(publicKey, '0');
    }
    throw error;
  }
}

/**
 * Create a transaction that includes account creation for unfunded recipient
 * @param recipient - The recipient public key
 * @param source - The source account for the transaction
 * @returns Promise<Operation> - Create account operation if needed, null otherwise
 */
export async function buildCreateAccountOp(
  recipient: string,
  source: string
): Promise<Operation | null> {
  const exists = await accountExists(recipient);

  if (!exists) {
    logger.info({ recipient }, 'Building create account operation for unfunded recipient');

    // Check if fee sponsorship is enabled
    if (config.enableFeeSponsorship && config.feeSponsorKey) {
      // Derive public key from the sponsor secret key
      const sponsorKeypair = Keypair.fromSecret(config.feeSponsorKey);
      const sponsorPublicKey = sponsorKeypair.publicKey();

      // Use fee sponsor public key as the source for account creation
      return Operation.createAccount({
        destination: recipient,
        startingBalance: '0.1', // Minimum balance for account creation
        source: sponsorPublicKey,
      }) as unknown as Operation;
    } else {
      // Use the envelope sender as the source
      return Operation.createAccount({
        destination: recipient,
        startingBalance: '0.1',
        source: source,
      }) as unknown as Operation;
    }
  }

  return null;
}

/**
 * Wrap a transaction with fee sponsorship if configured
 * @param transaction - The transaction to wrap
 * @returns Promise<Transaction> - Fee-bumped transaction if sponsorship is enabled
 */
export async function wrapWithFeeSponsorship(transaction: any): Promise<any> {
  if (!config.enableFeeSponsorship || !config.feeSponsorKey) {
    return transaction;
  }

  try {
    const sponsorKeypair = Keypair.fromSecret(config.feeSponsorKey);

    // Build a fee-bump transaction
    const feeBumpTransaction = TransactionBuilder.buildFeeBumpTransaction(
      sponsorKeypair,
      '10000', // Fee in stroops (0.001 XLM)
      transaction,
      config.networkPassphrase
    );

    logger.info('Transaction wrapped with fee sponsorship');
    return feeBumpTransaction;
  } catch (error) {
    logger.error({ error }, 'Failed to wrap transaction with fee sponsorship');
    // Return original transaction if fee sponsorship fails
    return transaction;
  }
}
