import {
  TransactionBuilder,
  Transaction,
  Operation,
  Address,
  Keypair,
  BASE_FEE,
  nativeToScVal,
} from '@stellar/stellar-sdk';
import { Server as SorobanServer } from '@stellar/stellar-sdk/rpc';
import crypto from 'crypto';
import { config } from '../config.js';
import { env } from '../config/env.js';
import { getAccountOrMock, buildCreateAccountOp } from './accounts.js';

const NETWORK_PASSPHRASE =
  process.env.NETWORK_PASSPHRASE || config.networkPassphrase || 'Test SDF Network ; September 2015';
const SOROBAN_RPC_URL =
  process.env.SOROBAN_RPC_URL || config.sorobanRpcUrl || 'https://soroban-testnet.stellar.org';

let sorobanServerInstance: SorobanServer | null = null;

function getSorobanServer(): SorobanServer {
  if (!sorobanServerInstance) {
    sorobanServerInstance = new SorobanServer(SOROBAN_RPC_URL);
  }
  return sorobanServerInstance;
}

function getEscrowContractId(): string {
  if (!env.ESCROW_CONTRACT_ID) {
    throw new Error('Escrow contract not configured');
  }
  return env.ESCROW_CONTRACT_ID;
}

export function computeEscrowId(envelopeId: string): Buffer {
  return crypto.createHash('sha256').update(envelopeId).digest();
}

export async function buildEscrowClaimTx(params: {
  envelopeId: string;
  recipient: string;
  preimage: string;
  sender?: string; // Optional sender for account creation funding
}): Promise<Transaction> {
  const { envelopeId, recipient, preimage, sender } = params;
  const claimSecret = Buffer.from(preimage, 'hex');

  if (claimSecret.length !== 32) {
    throw new Error('Preimage must be a 32-byte hex string');
  }

  // Use getAccountOrMock to handle unfunded accounts gracefully
  const account = await getAccountOrMock(recipient);
  const escrowId = computeEscrowId(envelopeId);

  const txBuilder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  });

  // Add create account operation if needed (for unfunded recipients)
  if (sender) {
    const createAccountOp = await buildCreateAccountOp(recipient, sender);
    if (createAccountOp) {
      txBuilder.addOperation(createAccountOp as any);
    }
  }

  // Add the claim operation
  txBuilder.addOperation(
    Operation.invokeContractFunction({
      contract: getEscrowContractId(),
      function: 'claim',
      args: [
        nativeToScVal(escrowId, { type: 'bytes' }),
        Address.fromString(recipient).toScVal(),
        nativeToScVal(claimSecret, { type: 'bytes' }),
      ],
    })
  );

  const tx = txBuilder.setTimeout(180).build();

  const prepared = await getSorobanServer().prepareTransaction(tx);
  return prepared as Transaction;
}

export async function submitEscrowRefund(params: {
  envelopeId: string;
  fundingSecret: string;
  mode: 'refund' | 'admin_refund';
}): Promise<{ txHash: string; status: string }> {
  const { envelopeId, fundingSecret, mode } = params;
  const escrowId = computeEscrowId(envelopeId);
  const fundingKeypair = Keypair.fromSecret(fundingSecret);
  // Use getAccountOrMock to handle unfunded accounts gracefully
  const fundingAccount = await getAccountOrMock(fundingKeypair.publicKey());

  const tx = new TransactionBuilder(fundingAccount, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: getEscrowContractId(),
        function: mode,
        args: [nativeToScVal(escrowId, { type: 'bytes' })],
      })
    )
    .setTimeout(180)
    .build();

  const prepared = await getSorobanServer().prepareTransaction(tx);
  prepared.sign(fundingKeypair);

  const submitResult = await getSorobanServer().sendTransaction(prepared);
  let status = 'NOT_FOUND';
  let retries = 0;

  while (status === 'NOT_FOUND' && retries < 20) {
    const response = await getSorobanServer().getTransaction(submitResult.hash);
    status = response.status;

    if (status !== 'NOT_FOUND') {
      break;
    }

    await new Promise((resolve) => setTimeout(resolve, 2000));
    retries += 1;
  }

  return { txHash: submitResult.hash, status };
}
