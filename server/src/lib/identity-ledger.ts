import { StrKey } from '@stellar/stellar-sdk';
import { horizonGet } from './funding.js';
import { sessionNetwork, type verifySession } from './jwt.js';
import { signerStatus } from './signer-policy.js';
import { verifiedNamesEnabled } from './verified-names-enabled.js';

type Account = { account_id: string; signers?: unknown; thresholds?: unknown; memoRequired?: boolean };
export type Reading =
  | { status: 'not checked' }
  | { status: 'pending activation' }
  | { status: 'active'; account: Account };

type Purpose = 'required' | 'contact' | { signIn: string };
type Start = { at: number; purpose: Purpose; source?: string; giftSender?: string };
export const ACCOUNT_STARTS_PER_SECOND = 2;
const PER_HOUR = 1_500 - 150; // Recovery's share is never lent to identity.
const SIGN_INS = 900;
const CONTACTS = 150;
const GIFT_NAMES_PER_WALLET = 120;
const HOUR_MS = 3_600_000;
const MAX_AGE_MS = 15 * 60_000;
const unchecked = { status: 'not checked' } as const;

/** No queue. Hold one start per second and at least 300 per hour for fresh checks.
 * Required reads can use any free start. Neither browsing nor cache hits enter here. */
function available(starts: Start[], time: number, purpose: Purpose, source?: string, count = 1) {
  if (starts.length + count > PER_HOUR || count > ACCOUNT_STARTS_PER_SECOND) return false;
  const free = ACCOUNT_STARTS_PER_SECOND - count;
  if (starts[starts.length - free - 1]?.at > time - 1_000) return false;
  if (purpose === 'required') return true;
  if (starts.some(s => s.at > time - 1_000 && s.purpose !== 'required')) return false;
  if (purpose === 'contact') {
    const checks = starts.filter(s => s.purpose === 'contact');
    if (checks.length >= CONTACTS) return false;
    // Two neighbours can each check ten rows in a minute. Leave thirty hourly starts for other sources.
    const shared = checks.filter(s => s.source === source && source !== undefined);
    return shared.length < 120 && shared.filter(s => s.at > time - 60_000).length < 20;
  }

  // A new signing key does not buy a new allowance. Exhaustion only skips the read.
  let total = 0, hour = 0, minute = 0;
  for (const start of starts) {
    if (typeof start.purpose === 'string') continue;
    total++;
    if (start.purpose.signIn !== purpose.signIn) continue;
    hour++;
    if (start.at > time - 60_000) minute++;
  }
  return total < SIGN_INS && hour < 120 && minute < 10;
}

type Viewer = Pick<ReturnType<typeof verifySession>, 'network' | 'sub' | 'accountStatus'>;
type SignerCheck = { at: number; reading: Reading };
/** `passes`: the wallet meets the signer rule for names (signer-policy.ts), so a name of it may be called verified. */
export type ContactCheck = { key: string; at: number; status: Reading['status']; passes: boolean };
const signerKey = (network: string, wallet: string) => JSON.stringify([network, wallet]);
const contactKey = (viewer: Viewer, id: string, wallet: string) =>
  JSON.stringify([viewer.network, viewer.sub, id, wallet]);

async function fetchAccount(wallet: string): Promise<Reading> {
  try {
    const account = await horizonGet<Account & { data?: Record<string, string> }>('/accounts/' + wallet, 4_000);
    if (account === null) return { status: 'pending activation' };
    if (account.account_id !== wallet) return unchecked;
    const { account_id, signers, thresholds } = account;
    const memoRequired = account.data?.['config.memo_required'] === 'MQ==';
    return { status: 'active', account: { account_id, signers, thresholds, memoRequired } };
  } catch {
    return unchecked;
  }
}

/** Rolling windows on a monotonic clock, independent of the rig's business time. */
export function makeAccountReader(now: () => number) {
  const starts: Start[] = [];
  const signers = new Map<string, SignerCheck>();
  const contacts = new Map<string, ContactCheck>();

  function trimWindow() {
    const time = now();
    while (starts.length && starts[0].at <= time - HOUR_MS) starts.shift();
    return time;
  }

  // Charge before yielding. Only admitted starts can allocate a slot.
  function start(wallet: string, purpose: Purpose, source?: string) {
    if (!verifiedNamesEnabled() || !StrKey.isValidEd25519PublicKey(wallet)) return;
    const time = trimWindow();
    if (!available(starts, time, purpose, source)) return;
    starts.push({ at: time, purpose, source });
    for (const cache of [signers, contacts]) {
      for (const [key, entry] of cache) if (entry.at <= time - MAX_AGE_MS) cache.delete(key);
    }
    return time;
  }

  function ageSeconds(at: number) {
    const age = now() - at;
    if (age >= 0 && age < MAX_AGE_MS) return Math.floor(age / 1000);
  }

  // Gift destinations are always fresh and cannot change the owner's next sign-in.
  async function read(wallet: string, purpose: Purpose = 'required'): Promise<Reading> {
    return start(wallet, purpose) === undefined ? unchecked : fetchAccount(wallet);
  }

  // Check the whole batch and charge every start synchronously. No other
  // request can spend the last slot between this decision and the reads.
  async function readGiftAccounts(sender: string, wallets: string[]) {
    if (!verifiedNamesEnabled() || !sender || wallets.length > ACCOUNT_STARTS_PER_SECOND || !wallets.every(w => StrKey.isValidEd25519PublicKey(w))) return unchecked;
    const time = trimWindow();
    const used = starts.filter(s => s.giftSender === sender);
    const excess = used.length + wallets.length - GIFT_NAMES_PER_WALLET;
    if (excess > 0) {
      // A pair may need the second-oldest start to expire too.
      const retryAfterSeconds = Math.ceil((used[excess - 1].at + HOUR_MS - time) / 1000);
      return { status: 'wallet limit', retryAfterSeconds } as const;
    }
    if (!available(starts, time, 'required', undefined, wallets.length)) return unchecked;
    for (let i = 0; i < wallets.length; i++) starts.push({ at: time, purpose: 'required', giftSender: sender });
    return { status: 'read', accounts: await Promise.all(wallets.map(fetchAccount)) } as const;
  }

  function rememberedSigner(wallet: string) {
    const entry = signers.get(signerKey(sessionNetwork(), wallet));
    if (verifiedNamesEnabled() && entry && ageSeconds(entry.at) !== undefined) return entry.reading;
  }

  // Only a verified signature or an authenticated reservation reaches this path.
  // Replace at start so an older, slower response cannot overwrite newer evidence.
  async function readSigner(wallet: string, signIn?: { signIn: string }): Promise<Reading> {
    const at = start(wallet, signIn ?? 'required');
    if (at === undefined) return unchecked;
    const entry: SignerCheck = { at, reading: unchecked };
    signers.set(signerKey(sessionNetwork(), wallet), entry);
    entry.reading = await fetchAccount(wallet);
    return entry.reading;
  }

  async function checkContact(viewer: Viewer, id: string, wallet: string, source: string) {
    const at = start(wallet, 'contact', source);
    if (at === undefined) return null;
    const entry: ContactCheck = { key: contactKey(viewer, id, wallet), at, status: 'not checked', passes: false };
    contacts.set(entry.key, entry);
    const reading = await fetchAccount(wallet);
    entry.status = reading.status;
    entry.passes = signerStatus(wallet, reading) === 'active';
    return entry;
  }

  // A list uses only a check this viewer requested on this row and wallet.
  // The sole exception is their own wallet, with matching signer and session
  // status on this network and no contact entry.
  // An explicit check answers from its own attempt, even if it had no start
  // (null) or another check finished while the route revalidated the row.
  function contactReading(viewer: Viewer, id: string, wallet: string, attempt?: ContactCheck | null) {
    if (!verifiedNamesEnabled() || attempt === null) return;
    const key = contactKey(viewer, id, wallet);
    if (attempt && attempt.key !== key) return;
    let entry = attempt ?? contacts.get(key);
    if (!entry && viewer.sub === wallet) {
      const own = signers.get(signerKey(viewer.network, wallet));
      const found = own && signerStatus(wallet, own.reading);
      if (own && found === viewer.accountStatus) entry = { key, at: own.at, status: own.reading.status, passes: found === 'active' };
    }
    if (!entry || entry.status === 'not checked') return;
    const age = ageSeconds(entry.at);
    if (age !== undefined) return { status: entry.status, ageSeconds: age, passes: entry.passes };
  }

  return Object.assign(read, { readGiftAccounts, rememberedSigner, readSigner, checkContact, contactReading });
}

// All feature callers in this API process share this instance.
export const readIdentityAccount = makeAccountReader(() => performance.now());
