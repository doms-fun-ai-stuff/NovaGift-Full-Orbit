import { fromAtomic } from './ids.js';

type Receipts = {
  status: string;
  openedTxId?: string | null;
  canceledTxId?: string | null;
  cancelReason?: string | null;
};

function hasReceipt(id?: string | null) {
  return !!id && /^[a-f0-9]{64}$/i.test(id);
}

// CLAIMED is terminal in Prisma. Older OPENED rows include a build-only
// "pending-submission" placeholder. Never promote those rows to payments.
export function isPaid(row: Receipts) {
  return row.status === 'CLAIMED' || (row.status === 'OPENED' && hasReceipt(row.openedTxId));
}

export function isRefunded(row: Receipts) {
  return (
    row.status === 'CANCELED' &&
    hasReceipt(row.canceledTxId) &&
    /refund/i.test(row.cancelReason ?? '')
  );
}

export function displayAmount(row: { amount: { toString(): string }; metadata: unknown }) {
  const amount = row.amount.toString();
  const meta = row.metadata as { amountUnit?: string } | null;
  return meta?.amountUnit === 'stroops' && /^\d+$/.test(amount)
    ? fromAtomic(BigInt(amount))
    : amount;
}
