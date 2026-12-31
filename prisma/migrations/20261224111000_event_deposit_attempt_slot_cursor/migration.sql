-- Where the walk to a reservation's sequence number goes on (server/src/lib/deposit-history.ts, slotHistory).
-- One look reads at most five pages of the owner's transactions, newest first. A wallet with more transactions than
-- that after the one that took the number was read from the top each time and never down to it, so its reservation
-- stayed PREPARED for good. NULL: the next walk starts at the newest transaction.
ALTER TABLE "EventDepositAttempt" ADD COLUMN "slotCursor" TEXT;
