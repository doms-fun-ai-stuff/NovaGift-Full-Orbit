import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { verifyClaimTransaction, extractContractInvocation } from '../verifyTx.js';
import { Server, Api } from '@stellar/stellar-sdk/rpc';
import {
  Account,
  Operation,
  TransactionBuilder,
  Networks,
  nativeToScVal,
  Address,
  Asset,
  StrKey,
} from '@stellar/stellar-sdk';

// Mock the RPC server
vi.mock('@stellar/stellar-sdk/rpc');

// Mock the config to provide network passphrase
vi.mock('../config', () => ({
  config: {
    networkPassphrase: 'Test SDF Network ; September 2015',
  },
}));

describe('verifyClaimTransaction', () => {
  it.each(['correct','wrong envelope','wrong recipient','wrong preimage','fee bump'])(
    'checks the actual escrow arguments for %s', async (variant) => {
      const contractId = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
      const recipient = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
      const other = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
      const envelopeId = 'd'.repeat(64);
      const escrowPreimage = 'e'.repeat(64);
      const prepared = new TransactionBuilder(new Account(recipient,'0'), {
        fee:'100', networkPassphrase: Networks.TESTNET,
      }).addOperation(Operation.invokeContractFunction({
        contract:contractId, function:'claim',
        args:[
          nativeToScVal(createHash('sha256').update(variant==='wrong envelope'?'other':envelopeId).digest(),{type:'bytes'}),
          new Address(variant==='wrong recipient'?other:recipient).toScVal(),
          nativeToScVal(Buffer.from(variant==='wrong preimage'?'b'.repeat(64):escrowPreimage,'hex'),{type:'bytes'}),
        ],
      })).setTimeout(30).build();
      const transaction = variant==='fee bump' ?
        TransactionBuilder.buildFeeBumpTransaction(other,'100',prepared,Networks.TESTNET) : prepared;
      const rpc = {getTransaction:vi.fn().mockResolvedValue({
        status:Api.GetTransactionStatus.SUCCESS, envelopeXdr:transaction.toEnvelope(), ledger:1234,
      })};
      vi.mocked(Server).mockImplementation(()=>rpc as unknown as Server);
      const proof = await verifyClaimTransaction({
        envelopeId, escrowPreimage, contractId, recipient, txHash:transaction.hash().toString('hex'),
        rpcUrl:'https://example.test',
      });
      expect(proof.success).toBe(['correct','fee bump'].includes(variant));
    }
  );

  it('should verify valid claim transaction successfully', async () => {
    // Create a test contract ID (using real format from env files)
    const testContractId = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    const testRecipient = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
    const testEnvelopeId = 'test-envelope-id';

    // Build a valid transaction with invokeContractFunction
    const account = new Account(testRecipient, '0');

    // Create a claim operation
    const operation = Operation.invokeContractFunction({
      contract: testContractId,
      function: 'claim',
      args: [
        nativeToScVal(Buffer.from(testEnvelopeId, 'utf8'), { type: 'bytes' }),
        new Address(testRecipient).toScVal(),
      ],
    });

    const transaction = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(operation)
      .setTimeout(30)
      .build();

    // Transaction is unsigned, which is fine for testing

    // Get the envelope XDR
    const envelopeXdr = transaction.toEnvelope().toXDR('base64');

    // Mock the server to return our transaction
    const mockServer = {
      getTransaction: vi.fn().mockResolvedValue({
        status: Api.GetTransactionStatus.SUCCESS,
        envelopeXdr,
        ledger: 12345,
        createdAt: '2024-01-01T00:00:00Z',
      }),
    };

    (Server as any).mockImplementation(() => mockServer);

    // Verify the transaction
    const result = await verifyClaimTransaction({
      txHash: 'test-hash-123',
      envelopeId: testEnvelopeId,
      contractId: testContractId,
      recipient: testRecipient,
      rpcUrl: 'https://soroban-testnet.stellar.org',
    });

    // Assertions
    expect(result.success).toBe(true);
    expect(result.details).toBeDefined();
    expect(result.details?.ledger).toBe(12345);
    expect(result.details?.operations).toBe(1);
  });

  it('should reject transaction with wrong contract ID', async () => {
    const testContractId = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    const wrongContractId = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
    const testRecipient = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
    const testEnvelopeId = 'test-envelope-id';

    // Build transaction with wrong contract
    const account = new Account(testRecipient, '0');

    const operation = Operation.invokeContractFunction({
      contract: wrongContractId, // Wrong contract!
      function: 'claim',
      args: [
        nativeToScVal(Buffer.from(testEnvelopeId, 'utf8'), { type: 'bytes' }),
        new Address(testRecipient).toScVal(),
      ],
    });

    const transaction = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(operation)
      .setTimeout(30)
      .build();

    const envelopeXdr = transaction.toEnvelope().toXDR('base64');

    const mockServer = {
      getTransaction: vi.fn().mockResolvedValue({
        status: Api.GetTransactionStatus.SUCCESS,
        envelopeXdr,
        ledger: 12345,
      }),
    };

    (Server as any).mockImplementation(() => mockServer);

    const result = await verifyClaimTransaction({
      txHash: 'test-hash-456',
      envelopeId: testEnvelopeId,
      contractId: testContractId, // Expecting this contract
      recipient: testRecipient,
      rpcUrl: 'https://soroban-testnet.stellar.org',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('Transaction does not contain a valid claim operation');
  });

  it('should reject transaction with wrong function name', async () => {
    const testContractId = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    const testRecipient = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

    const account = new Account(testRecipient, '0');

    // Wrong function name
    const operation = Operation.invokeContractFunction({
      contract: testContractId,
      function: 'transfer', // Not 'claim' or 'open'!
      args: [],
    });

    const transaction = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(operation)
      .setTimeout(30)
      .build();

    const envelopeXdr = transaction.toEnvelope().toXDR('base64');

    const mockServer = {
      getTransaction: vi.fn().mockResolvedValue({
        status: Api.GetTransactionStatus.SUCCESS,
        envelopeXdr,
      }),
    };

    (Server as any).mockImplementation(() => mockServer);

    const result = await verifyClaimTransaction({
      txHash: 'test-hash-789',
      envelopeId: 'test-envelope',
      contractId: testContractId,
      recipient: testRecipient,
      rpcUrl: 'https://test.stellar.org',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('Transaction does not contain a valid claim operation');
  });
  it('should reject transaction with wrong status', async () => {
    const mockServer = {
      getTransaction: vi.fn().mockResolvedValue({
        status: Api.GetTransactionStatus.FAILED,
        envelopeXdr: null,
      }),
    };

    (Server as any).mockImplementation(() => mockServer);

    const result = await verifyClaimTransaction({
      txHash: 'test-hash',
      envelopeId: 'test-envelope',
      contractId: 'test-contract',
      recipient: 'GTEST...',
      rpcUrl: 'https://test.stellar.org',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('Transaction status: FAILED');
  });

  it('should reject transaction without envelope', async () => {
    const mockServer = {
      getTransaction: vi.fn().mockResolvedValue({
        status: Api.GetTransactionStatus.SUCCESS,
        envelopeXdr: null,
      }),
    };

    (Server as any).mockImplementation(() => mockServer);

    const result = await verifyClaimTransaction({
      txHash: 'test-hash',
      envelopeId: 'test-envelope',
      contractId: 'test-contract',
      recipient: 'GTEST...',
      rpcUrl: 'https://test.stellar.org',
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe('Transaction envelope not found');
  });

  it('should handle RPC errors gracefully', async () => {
    const mockServer = {
      getTransaction: vi.fn().mockRejectedValue(new Error('Network error')),
    };

    (Server as any).mockImplementation(() => mockServer);

    const result = await verifyClaimTransaction({
      txHash: 'test-hash',
      envelopeId: 'test-envelope',
      contractId: 'test-contract',
      recipient: 'GTEST...',
      rpcUrl: 'https://test.stellar.org',
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe('Network error');
  });

  it('should work with mainnet passphrase', async () => {
    // Mock config with mainnet passphrase
    const mainnetPassphrase = 'Public Global Stellar Network ; September 2015';
    vi.doMock('../config', () => ({
      config: {
        networkPassphrase: mainnetPassphrase,
      },
    }));

    const testContractId = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    const testRecipient = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

    const account = new Account(testRecipient, '0');

    // Build with mainnet passphrase
    const operation = Operation.invokeContractFunction({
      contract: testContractId,
      function: 'claim',
      args: [],
    });

    const transaction = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: mainnetPassphrase,
    })
      .addOperation(operation)
      .setTimeout(30)
      .build();

    const envelopeXdr = transaction.toEnvelope().toXDR('base64');

    const mockServer = {
      getTransaction: vi.fn().mockResolvedValue({
        status: Api.GetTransactionStatus.SUCCESS,
        envelopeXdr,
        ledger: 12345,
      }),
    };

    (Server as any).mockImplementation(() => mockServer);

    // Re-import to get fresh module with new mock
    const { verifyClaimTransaction: verifyWithMainnet } = await import('../verifyTx.js');

    const result = await verifyWithMainnet({
      txHash: 'test-mainnet-hash',
      envelopeId: 'test-envelope',
      contractId: testContractId,
      recipient: testRecipient,
      rpcUrl: 'https://soroban.stellar.org',
    });

    expect(result.success).toBe(true);
  });
});

describe('extractContractInvocation', () => {
  it('should extract contract invocation details from valid XDR', () => {
    const testContractId = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    const testRecipient = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

    // Build a transaction with a contract invocation
    const account = new Account(testRecipient, '0');

    const operation = Operation.invokeContractFunction({
      contract: testContractId,
      function: 'test_function',
      args: [nativeToScVal('test', { type: 'string' }), nativeToScVal(123, { type: 'i32' })],
    });

    const transaction = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(operation)
      .setTimeout(30)
      .build();

    const envelopeXdr = transaction.toEnvelope().toXDR('base64');

    // Test with explicit passphrase
    const result = extractContractInvocation(envelopeXdr, Networks.TESTNET);

    expect(result).not.toBeNull();
    expect(result?.contractId).toBe(testContractId);
    expect(result?.functionName).toBe('test_function');
    expect(result?.args).toBeDefined();
    expect(result?.args?.length).toBe(2);
  });

  it('should work with mainnet passphrase for extractContractInvocation', () => {
    const testContractId = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    const mainnetPassphrase = 'Public Global Stellar Network ; September 2015';

    const account = new Account('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', '0');

    const operation = Operation.invokeContractFunction({
      contract: testContractId,
      function: 'mainnet_function',
      args: [],
    });

    const transaction = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: mainnetPassphrase,
    })
      .addOperation(operation)
      .setTimeout(30)
      .build();

    const envelopeXdr = transaction.toEnvelope().toXDR('base64');

    // Extract with mainnet passphrase
    const result = extractContractInvocation(envelopeXdr, mainnetPassphrase);

    expect(result).not.toBeNull();
    expect(result?.contractId).toBe(testContractId);
    expect(result?.functionName).toBe('mainnet_function');
  });

  it('should return null for invalid XDR', () => {
    const result = extractContractInvocation('invalid-xdr');
    expect(result).toBeNull();
  });

  it('should handle empty XDR gracefully', () => {
    const result = extractContractInvocation('');
    expect(result).toBeNull();
  });

  it('should return null for transaction without contract invocation', () => {
    const account = new Account('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', '0');

    // Create a payment operation instead of contract invocation
    const operation = Operation.payment({
      destination: 'GB7TAYRUZGE6TVT7NHP5SMIZRNQA6PLM423EYISAOAP3MKYIQMVYP2JO',
      asset: Asset.native(),
      amount: '10',
    });

    const transaction = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(operation)
      .setTimeout(30)
      .build();

    const envelopeXdr = transaction.toEnvelope().toXDR('base64');

    const result = extractContractInvocation(envelopeXdr);

    expect(result).toBeNull();
  });
});
