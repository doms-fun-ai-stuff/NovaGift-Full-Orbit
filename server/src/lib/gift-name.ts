import type { Prisma } from '@prisma/client';
import { readIdentityAccount } from './identity-ledger.js';
import { sessionNetwork, type verifySession } from './jwt.js';
import { mayUseNames, signerStatus } from './signer-policy.js';
import { Name, publicName } from './verified-names.js';
import { verifiedNamesEnabled } from './verified-names-enabled.js';

export type GiftName = { username: string; network: string; wallet: string };
type Sender = Pick<ReturnType<typeof verifySession>, 'network' | 'accountStatus' | 'sub'>;
export type GiftMatch = { status: 'match'; memoRequired?: true; name: string; wallet: string; network: string; accountStatus: 'active' | 'pending activation' };
type Refusal =
  | { status: 'address changed' | 'network changed' | 'no match' | 'not checked' | 'not verified' }
  | { status: 'wallet limit'; retryAfterSeconds: number };

async function checkNames(names: GiftName[]): Promise<Refusal | undefined> {
  for (const { username, network, wallet } of names) {
    const match = await publicName(network, username);
    if (match?.name !== username) return { status: 'no match' };
    if (match.wallet !== wallet) return { status: 'address changed' };
  }
}

/** Check every displayed binding before the first ledger read and again after
 * the round trip. The transaction still locks and rechecks them before writing. */
export async function resolveNamesForGift(names: GiftName[], sender: Sender): Promise<{ status: 'match'; matches: GiftMatch[] } | Refusal> {
  if (!verifiedNamesEnabled()) return { status: 'not checked' };
  if (names.some(n => !Name.safeParse(n.username).success)) return { status: 'no match' };
  try {
    const network = sessionNetwork();
    if (sender?.network !== network || names.some(n => n.network !== network)) return { status: 'network changed' };
    if (!mayUseNames(sender.accountStatus)) return { status: 'not checked' };
    const before = await checkNames(names);
    if (before) return before;
    const result = await readIdentityAccount.readGiftAccounts(sender.sub, names.map(n => n.wallet));
    if (result.status !== 'read') return result;
    if (!verifiedNamesEnabled()) return { status: 'not checked' };
    const matches: GiftMatch[] = [];
    for (const [i, account] of result.accounts.entries()) {
      const { username: name, wallet } = names[i];
      const accountStatus = signerStatus(wallet, account);
      if (accountStatus === 'not checked') return { status: 'not checked' };
      // Reserved by this wallet, which has changed how it signs since: nobody may call the name verified now.
      if (!mayUseNames(accountStatus)) return { status: 'not verified' };
      const memoRequired = account.status === 'active' && account.account.memoRequired;
      matches.push({ status: 'match', name, wallet, network, accountStatus, ...(memoRequired ? { memoRequired: true } : {}) });
    }
    return await checkNames(names) ?? { status: 'match', matches };
  } catch {
    return { status: 'not checked' };
  }
}

export async function resolveNameForGift(username: string, wallet: string, network: string, sender: Sender): Promise<GiftMatch | Refusal> {
  const result = await resolveNamesForGift([{ username, wallet, network }], sender);
  return result.status === 'match' ? result.matches[0] : result;
}

/** Only after bindingRefusal has checked the network. A visibility update needs
 * a conflicting lock, held off until the addition or the whole send commits.
 * No account read here, even for a project with many named recipients. */
export async function invalidGiftNames<T extends GiftName>(tx: Prisma.TransactionClient, names: T[]): Promise<T[]> {
  if (!names.length || !verifiedNamesEnabled()) return names;
  const network = sessionNetwork();
  const wallets = names.map(row => row.wallet);
  const visible = await tx.$queryRaw<{ wallet: string; name: string }[]>`
    SELECT "wallet", "name" FROM "VerifiedName"
    WHERE "network" = ${network} AND "discoverable" = true AND "wallet" = ANY(${wallets}::text[])
    ORDER BY "wallet" FOR SHARE`;
  const byWallet = new Map(visible.map(row => [row.wallet, row.name]));
  if (!verifiedNamesEnabled()) return names;
  return names.filter(row => row.network !== network || byWallet.get(row.wallet) !== row.username);
}
