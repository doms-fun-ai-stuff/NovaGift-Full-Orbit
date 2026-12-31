import type { Contact } from '@prisma/client';
import { prisma } from '../db/client.js';
import { readIdentityAccount, type ContactCheck } from './identity-ledger.js';
import type { verifySession } from './jwt.js';
import { mayUseNames } from './signer-policy.js';
import { verifiedNamesEnabled } from './verified-names-enabled.js';

/** Only the original columns are visible during rollback. The stored lookup source stays private. */
function originalFields(row: Contact) {
  const { id, createdAt, updatedAt, displayName, email, wallet, tags, lastUsedAt, ownerWallet } = row;
  return { id, createdAt, updatedAt, displayName, email, wallet, tags, lastUsedAt, ownerWallet };
}

/** Recheck saved links in one database read per page. No client-supplied label is trusted. */
export async function contactViews(
  rows: Contact[], session: ReturnType<typeof verifySession>, attempt?: ContactCheck | null,
) {
  const { network } = session;
  if (!verifiedNamesEnabled()) return rows.map(originalFields);

  const names = rows.flatMap(row => row.sourceName ? [row.sourceName] : []);
  const visible = new Map<string, string>();
  let unavailable = false;
  if (names.length) {
    try {
      const matches = await prisma.verifiedName.findMany({
        where: { network, discoverable: true, name: { in: names } },
        select: { name: true, wallet: true },
      });
      for (const match of matches) visible.set(match.name, match.wallet);
    } catch {
      unavailable = true;
    }
  }

  return rows.map(row => {
    const holder = row.sourceName ? visible.get(row.sourceName) : undefined;
    // The username this contact was saved with can be looked up, and answers with another wallet. Never which one.
    const moved = holder !== undefined && holder !== row.wallet;
    const item = { ...originalFields(row), network, ...(moved && { nameMoved: true }) };
    if (!row.wallet) return { ...item, label: 'email only', ageSeconds: null };
    const reading = readIdentityAccount.contactReading(session, row.id, row.wallet, attempt);
    if (!reading || (row.sourceName && unavailable)) {
      return { ...item, label: 'not checked', ageSeconds: null };
    }
    const { status, ageSeconds, passes } = reading;
    const namelessSelf = row.wallet === session.sub && !mayUseNames(session.accountStatus);
    if (!namelessSelf && passes && holder === row.wallet) {
      return { ...item, name: row.sourceName, label: 'verified', ageSeconds };
    }
    return { ...item, label: status, ageSeconds };
  });
}
