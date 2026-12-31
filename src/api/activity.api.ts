import type { Presentation } from '@/lib/presentation';
import { requestJson } from './http';

/** One gift paid to the signed-in wallet and confirmed on the ledger (server/src/routes/activity/received.ts). */
export interface ReceivedGift {
  /** What arrived, in 7-decimal units of `assetCode`. */
  amountAtomic: string;
  assetCode: string;
  confirmedAt: string;
  txHash: string;
  explorerUrl: string | null;
  senderName: string | null;
  title: string | null;
  presentation: Presentation;
}

/** The newest this answer holds; there can be older ones. */
export const RECEIVED_NEWEST = 50;

export const fetchReceivedGifts = async () =>
  (await requestJson<{ gifts: ReceivedGift[] }>('/api/activity/received', { auth: true })).gifts;
