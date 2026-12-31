import { useCallback, useEffect, useRef, useState } from 'react';
import { skinLockedDetails } from '@/api/aura.api';
import { fetchFunding, type Funding } from '@/api/funding.api';
import { createGiftProject, deleteGiftProject } from '@/api/gift.api';
import { errorCode, errorText } from '@/api/http';
import { deleteRefusal } from '@/api/drafts.api';
import { readPendingDeposit, subscribePendingDeposit } from '@/components/studio/pendingDeposit';
import { PAYMENT_IN_PROGRESS, paymentInProgress } from '@/components/studio/paymentLock';
import { fetchProject, type ProjectDetail } from '@/api/projects.api';
import { addRecipients } from '@/api/recipients.api';
import { expectedRecipients, prepareStandardFunding, sendStandardGifts } from '@/api/standard.api';
import { ApiError } from '@/lib/api/errors';
import { fetchSentBoundGifts, addBoundRecipients, expectedWithBound, sendBoundGifts } from '@/api/boundGift.api';
import { isBoundTo, recipientLabel } from '@/lib/boundGift';
import { allRequestedBack } from '@/lib/refundStatus';
import { shortAddress } from '@/lib/stellarAddress';
import { loginWithWallet } from '@/lib/auth';
import {
  clearGiftDraft,
  readGiftDraft,
  readLastGift,
  rememberLastGift,
  saveGiftDraft,
  type GiftDraft,
  type GiftForm,
  type LastGift,
} from '@/lib/giftDraft';
import { label } from '@/components/gift/editions';
import { readPresentation, type Presentation } from '@/lib/presentation';
import { newIdempotencyKey } from '@/lib/idempotency';
import { deviceTimeZone } from '@/lib/eventTime';
import { getSessionToken, setSessionToken } from '@/lib/session';
import { classifyWalletError } from '@/lib/wallet/walletProblems';
import { formatXlm, stroopsToXlm, xlmToStroops } from '@/lib/stellarAmount';
import { skinName } from '@/store/skins';
import { skinLockedMessage } from '@/utils/rewards';

/**
 * idle: nothing started; working: a step is running; resume: a started gift
 * waits for the sender (after a reload or an error); paying: the payment step
 * is on screen; sent: the gift was emailed; changed: the gift's recipient was changed in
 * Studio, so nothing goes on until the sender chooses what to do. Unknown waits for
 * a fresh read after a send whose outcome could not be established.
 */
export type SendPhase = 'idle' | 'working' | 'resume' | 'paying' | 'sent' | 'changed' | 'unknown';

/** A recipient as the server has it, for the notice when it differs from what this page shows. `wallet`: bound to that wallet. */
export type ServerRecipient = NonNullable<GiftDraft['sentTo']>[number];

/** The wallet a session token was issued to (its subject), or null when unreadable. */
function sessionWallet(token: string): string | null {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const sub = (JSON.parse(atob(payload)) as { sub?: unknown }).sub;
    return typeof sub === 'string' ? sub : null;
  } catch {
    return null;
  }
}

/** A session for this wallet: reuses the current one, otherwise signs in (one wallet approval). */
async function ensureSession(owner: string): Promise<void> {
  const token = getSessionToken();
  if (token && sessionWallet(token) === owner) return;
  const session = await loginWithWallet();
  // The session is stored only for the wallet connected right now; a sign-in for any other account is not used.
  if (session.publicKey !== owner || !setSessionToken(session.token)) {
    throw new Error('Your wallet switched accounts while signing in. Switch back to the account you started with, then try again.');
  }
}

/** An answer that never comes ends like one that was lost, so no step runs for ever. A send takes the server seconds. */
const ANSWER_TIMEOUT_MS = 30_000;
function within<T>(answer: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No answer in time.')), ANSWER_TIMEOUT_MS);
    answer.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** What a check says when it could not settle a send; the page goes on saying that it does not know. */
const NOT_FOUND_YET = 'No sent gift is recorded so far, but the first try may still be on its way. Wait a moment and check again, or send it again.';
const NOT_READ = 'This gift could not be read just now. Check again in a moment.';
const PUT_OFF = 'This try was put off before the gift was looked at, so we still do not know about the first one. Wait a moment, then try again.';

/** A pass was issued, even if this browser did not see the answer. */
function issuedGift(project: ProjectDetail): NonNullable<GiftDraft['sent']> | null {
  const issued = project.recipients.find((r) => r.status !== 'draft');
  if (!issued) return null;
  const expiresAt = issued.gift?.expiresAt ?? null;
  return issued.status === 'opened' || issued.status === 'expired' || issued.status === 'canceled'
    ? { expiresAt, status: issued.status } : { expiresAt };
}

const stroopsOf = (amount: string): bigint | null => {
  try {
    return xlmToStroops(amount);
  } catch {
    return null;
  }
};
/**
 * The project was last prepared for this gift's amount. A project keeps that total until it is prepared again, so after
 * a change in Studio what it says is due can be for another amount: nothing is asked of the wallet on it.
 */
export const preparedFor = (funding: Funding, draft: GiftDraft): boolean => BigInt(funding.requiredAtomic) === stroopsOf(draft.amount);
const serverRecipients = (project: ProjectDetail): ServerRecipient[] =>
  project.recipients.map((r) => ({ email: r.email ?? '', amount: r.amount, ...(isBoundTo(r) ? { wallet: r.wallet } : {}) }));

/**
 * The server's recipients when they differ from the gift this page shows (the draft: one email and amount,
 * compared case-blind and in stroops), else null. None at all is fine as long as the project never had its one
 * recipient: the flow adds them. Once they were added (funding is prepared only after that), somebody removed them.
 */
function changedRecipients(project: ProjectDetail, draft: GiftDraft): ServerRecipient[] | null {
  const list = serverRecipients(project);
  if (list.length === 0) return draft.recipientAdded || project.funding ? list : null;
  const [only] = list;
  const same =
    list.length === 1 && only.email.trim().toLowerCase() === draft.email.trim().toLowerCase() && stroopsOf(only.amount) === stroopsOf(draft.amount) &&
    // A gift to a wallet is the same gift only while it is bound to the same wallet; an emailed one only while it is bound to none.
    (only.wallet ?? '') === (isBoundTo(draft) ? draft.wallet : '') &&
    (!draft.username && !draft.walletOnly || project.recipients[0].boundNetwork === draft.network);
  return same ? null : list;
}

// Rebuild a Studio send from the issued rows. Never merge an old binding into a new destination.
function sentDraft(draft: GiftDraft, sent: NonNullable<GiftDraft['sent']>, project: ProjectDetail | null): GiftDraft {
  const event = project?.qrEvent;
  const issued = project?.recipients.filter(r => r.status !== 'draft') ?? [];
  const clean: GiftDraft = {
    owner: draft.owner, projectId: draft.projectId, idempotencyKey: draft.idempotencyKey,
    amount: '0', email: '', expiresInMinutes: draft.expiresInMinutes, sent, paidAgain: draft.paidAgain,
    note: event?.note ?? '', senderName: event?.senderName ?? '', presentation: event?.presentation ?? readPresentation(null),
  };
  if (!event?.presentation || !issued.length || issued.some(r =>
    (!isBoundTo(r) && !r.email?.trim()) || (stroopsOf(r.amount) ?? 0n) <= 0n)) {
    return { ...clean, sentTo: [] };
  }
  const to = issued.map(r => {
    if (!isBoundTo(r)) return { email: r.email!, amount: r.amount };
    const wallet = r.wallet!;
    return { email: '', amount: r.amount, wallet, recipientName: r.name === shortAddress(wallet) ? undefined : r.name };
  });
  if (to.length === 1) return { ...clean, ...to[0], network: issued[0].boundNetwork };
  return { ...clean, amount: stroopsToXlm(to.reduce((sum, r) => sum + xlmToStroops(r.amount), 0n)), sentTo: to };
}

/** A Studio reference alone when the issued details could not be established. */
function lastGiftOf(draft: GiftDraft & { projectId: string }): LastGift {
  const to = draft.sentTo;
  const projectId = draft.projectId;
  if (to?.length === 0) return { projectId, email: '', amount: '' };
  const designName = label(draft.presentation).name;
  if (!to) return { projectId, email: recipientLabel(draft), amount: draft.amount, designName };
  const total = to.reduce((sum, r) => sum + (stroopsOf(r.amount) ?? 0n), 0n);
  return { projectId, email: to.length === 1 ? recipientLabel(to[0]) : `${to.length} recipients`, amount: stroopsToXlm(total), designName };
}

function remainingFunds(funding: Funding | null): string | null {
  if (!funding) return null;
  const amount = BigInt(funding.fundedAtomic) - BigInt(funding.refundedAtomic);
  return amount > 0n ? amount.toString() : null;
}

/** Start a new gift is refused while a payment for this one is held (the same rule as Start over). */
const HELD_PAYMENT = 'A payment for this gift is still being checked, so a new gift cannot be started until it is settled.';

/** "a@example.com, 5 XLM" for each recipient. */
export function recipientsText(list: ServerRecipient[]): string {
  return list.map((r) => `"${recipientLabel(r)}, ${stroopsOf(r.amount) === null ? `${r.amount} XLM` : formatXlm(stroopsOf(r.amount)!)}"`).join(', ');
}

/** Words for any failure along the way; the gift itself stays resumable. */
function explain(error: unknown): string {
  const locked = skinLockedDetails(error);
  if (locked) return skinLockedMessage(skinName(locked.skinId), locked.minAuraPoints, locked.auraPoints);
  if ((error as { code?: string } | null)?.code === 'AUTH_REQUIRED') {
    // The refused session was already ended where the 401 arrived (authenticatedFetch), and only that one:
    // the next try signs in again, and a late answer for an earlier wallet signs nobody else out.
    return 'Your sign-in expired. Try again to sign in with your wallet.';
  }
  const wallet = classifyWalletError(error);
  return wallet ? wallet.message : errorText(error);
}

/**
 * Sends a personal gift as a one-recipient STANDARD project: create it, add
 * the recipient, prepare its funding with the chosen look and note, pay with
 * the wallet (the payment step uses the Studio deposit hook), then email it.
 *
 * Each step checks what is already done, and the draft (with the project id
 * and the key that makes creation idempotent) is saved before the next step,
 * so a double click, a reload or a retry continues where it stopped and never
 * creates a second project or a second payment.
 */
export function useSendGift(owner: string | null) {
  const [draft, setDraft] = useState<GiftDraft | null>(null);
  const [funding, setFunding] = useState<Funding | null>(null);
  // The project whose money was read here, also when nothing had arrived (funding then stays null until it is prepared).
  // Before there is a project: the creation key that was not used yet, so nothing can have been paid.
  const [moneyRead, setMoneyRead] = useState<string | null>(null);
  /** What a read or an answer of the server says was paid for a project (null: nothing was prepared yet). Known from here on. */
  const setMoney = useCallback((id: string, now: Funding | null) => {
    setFunding(now);
    setMoneyRead(id);
  }, []);
  const [ownerWallet, setOwnerWallet] = useState<string | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keptProject, setKeptProject] = useState<string | null>(null);
  const [autoPay, setAutoPay] = useState(false);
  // The server's recipients, when they differ from this gift: nothing is prepared, paid or sent meanwhile.
  const [changed, setChanged] = useState<ServerRecipient[] | null>(null);
  // With it, the funds the project already holds (stroops), so the notice is true about money.
  const showChanged = useCallback((list: ServerRecipient[], project: ProjectDetail) => {
    setMoney(project.id, project.funding);
    setChanged(list);
  }, [setMoney]);
  const busy = useRef(false);
  // The project a press here has just made or taken over: the steps of that press read it.
  const readByPress = useRef<string | null>(null);
  // A payment for this gift that may have reached Stellar but is not recorded yet (shared by every tab).
  const projectId = draft?.projectId ?? null;
  const [paymentPending, setPaymentPending] = useState(false);
  // Counts the held payments that were settled while this page was open: each time the gift is read again (below).
  const [settled, setSettled] = useState(0);
  useEffect(() => {
    let held = !!projectId && readPendingDeposit(projectId) !== null;
    setPaymentPending(held);
    if (!projectId) return;
    return subscribePendingDeposit(projectId, () => {
      const was = held;
      held = readPendingDeposit(projectId) !== null;
      setPaymentPending(held);
      if (!was || held) return;
      // Recorded, refused or set aside, here, in an earlier visit or in another tab: what is due has to be read.
      readByPress.current = null;
      setMoneyRead(null);
      setSettled((n) => n + 1);
    });
  }, [projectId]);

  const [lastGift, setLastGift] = useState<LastGift | null>(null);

  // A draft belongs to one wallet: switching wallets shows that wallet's own draft, if any. A gift
  // emailed on an earlier visit is not shown again: the page starts with a fresh form and a link to it.
  useEffect(() => {
    const saved = owner ? readGiftDraft(owner) : null;
    if (owner && saved?.sent) {
      const last = saved.projectId ? lastGiftOf({ ...saved, projectId: saved.projectId }) : null;
      if (last) rememberLastGift(owner, last);
      clearGiftDraft(owner);
      setDraft(null);
    } else {
      setDraft(saved);
    }
    setKeptProject(null);
    setLastGift(owner ? readLastGift(owner) : null);
    setFunding(null);
    setMoneyRead(null);
    setError(null);
    setChanged(null);
  }, [owner]);

  const persist = useCallback((next: GiftDraft) => {
    saveGiftDraft(next);
    setDraft(next);
    if (next.sent && next.projectId) {
      const last = lastGiftOf({ ...next, projectId: next.projectId });
      if (last) rememberLastGift(next.owner, last);
      setLastGift(last);
    }
  }, []);

  // A recovered receipt and its balance come from the same project read.
  const markSent = useCallback((current: GiftDraft, sent: NonNullable<GiftDraft['sent']>, project: ProjectDetail | null) => {
    setFunding(project?.funding ?? null);
    persist(sentDraft(current, sent, project));
  }, [persist]);

  // A read started before the send cannot settle it, and one started before a press of the sender's cannot decide what
  // that press shows. Ignore late answers, also failures, after a new check, a press or a wallet change.
  const reading = useRef(0);
  useEffect(() => () => {
    reading.current++;
    readByPress.current = null;
  }, [owner]);
  /**
   * Looks for the gift after a send whose answer was lost. Finding it settles the send. Not finding it proves nothing: the
   * send may still be waiting on the server (for its look at the wallet, say) and go out after this read. So the mark
   * stays, and with it the page that says it does not know, until a send of the same project answers (sendAgain).
   */
  const checkSend = useCallback(async (current: GiftDraft) => {
    const token = getSessionToken();
    if (!current.projectId || !token || sessionWallet(token) !== current.owner) return;
    const turn = ++reading.current;
    const [project, records] = await Promise.all([
      within(fetchProject(current.projectId)).catch(() => null),
      isBoundTo(current) ? within(fetchSentBoundGifts(current.projectId)).catch(() => null) : null,
    ]);
    if (turn !== reading.current) return;
    const issued = project && issuedGift(project);
    if (issued || records?.length) {
      // A sender record alone proves issue, but cannot tell us the project's design.
      markSent(current, issued ?? { expiresAt: null }, issued ? project : null);
      return;
    }
    setError(project ? NOT_FOUND_YET : NOT_READ);
    if (!project) return;
    setMoney(current.projectId, project.funding);
    setOwnerWallet(project.ownerWallet ?? null);
  }, [markSent, setMoney]);

  // After a reload the draft may lag behind the server (the gift was emailed, or paid, just before
  // the page went away): read the project once and show where the gift truly is. Reading needs
  // this wallet's session; without one, Continue signs in and does the same check first.
  // The same when a payment that was being checked is settled: only the payment step of this page hears its result.
  const unsentProject = draft && !draft.sent ? draft.projectId ?? null : null;
  useEffect(() => {
    const token = getSessionToken();
    if (!owner || !unsentProject || !token || sessionWallet(token) !== owner) return;
    const saved = readGiftDraft(owner);
    if (saved?.projectId === unsentProject && saved.sendPending) {
      if (!busy.current) void checkSend(saved);
      return;
    }
    if (busy.current || readByPress.current === unsentProject) return;
    const turn = reading.current;
    let cancelled = false;
    fetchProject(unsentProject)
      .then((project) => {
        const current = readGiftDraft(owner);
        if (cancelled || turn !== reading.current || current?.projectId !== unsentProject || current.sent) return;
        setMoneyRead(unsentProject);
        setOwnerWallet(project.ownerWallet ?? null);
        const emailed = issuedGift(project);
        if (emailed) return markSent(current, emailed, project);
        const differs = changedRecipients(project, current);
        if (differs) return showChanged(differs, project);
        if (project.funding && BigInt(project.funding.fundedAtomic) > 0n) setFunding(project.funding);
      })
      .catch((err) => {
        // Whether it is paid is not known here, so the page says that it was not read; Try again reads it before anything else.
        if (!cancelled && turn === reading.current && !busy.current) setError(explain(err));
      });
    return () => {
      cancelled = true;
    };
  }, [owner, unsentProject, settled, markSent, checkSend, showChanged]);

  const run = async (task: () => Promise<void>) => {
    if (busy.current) return; // a second click while a step runs does nothing
    busy.current = true;
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(explain(err));
    } finally {
      busy.current = false;
      setStep(null);
    }
  };

  /**
   * The amount changed in Studio after the ledger was prepared (prepare_again): prepare it again for the
   * recipient as it is now, sending nothing about the look (the stored one stays). The rest due then waits for
   * the sender's own click; only a gift already paid in full is emailed.
   */
  const prepareAgain = async (current: GiftDraft & { projectId: string }) => {
    setStep('Preparing the payment…');
    const prepared = await prepareStandardFunding(current.projectId, {});
    setMoney(current.projectId, prepared.funding);
    if (prepared.funding.isFullyFunded) await send(current, false); // the same send, once, with its own refusals handled
    else if (!preparedFor(prepared.funding, current)) await readAgain(current);
  };

  /**
   * The project's total is not this gift's: the list was changed elsewhere after this page read it. How it reads now is
   * shown before the wallet can be asked for anything. (Changed back meanwhile, it is this gift again: Continue goes on.)
   */
  const readAgain = async (current: GiftDraft & { projectId: string }) => {
    setStep('Checking what changed in this gift…');
    const latest = await fetchProject(current.projectId);
    const emailed = issuedGift(latest);
    if (emailed) return markSent(current, emailed, latest);
    const differs = changedRecipients(latest, current);
    if (differs) showChanged(differs, latest);
  };

  const send = async (current: GiftDraft & { projectId: string }, mayPrepareAgain = true): Promise<void> => {
    // A gift to a wallet is not emailed: the send holds its amount for that wallet and makes the link the sender shares.
    const bound = isBoundTo(current);
    setStep(bound ? 'Creating the invitation…' : 'Emailing the gift…');
    const expectedDesign = { note: current.note, senderName: current.senderName, presentation: current.presentation };
    const turn = ++reading.current;
    setAutoPay(false);
    persist({ ...current, sendPending: true });
    let result;
    try {
      // What this page shows is what may be sent: the server refuses if the project now holds anyone else.
      result = await within(bound
        ? sendBoundGifts(current.projectId, expectedWithBound([{ amount: current.amount, wallet: current.wallet, boundNetwork: current.network, username: current.username, walletOnly: current.walletOnly }]), expectedDesign, current.expiresInMinutes)
        : sendStandardGifts(current.projectId, expectedRecipients([current]), expectedDesign, current.expiresInMinutes));
    } catch (error) {
      if (turn !== reading.current) return;
      if ((error as { code?: string } | null)?.code === 'AUTH_REQUIRED') {
        persist(current); // refused at the door: this try sent nothing (an earlier one is still unknown)
        throw error;
      }
      const code = errorCode(error);
      const status = error instanceof ApiError ? error.status : undefined;
      // The two explicit 503 refusals come before any hold. A generic server failure proves nothing.
      const refused = status === 503 && (code === 'horizon_unavailable' || code === 'not_checked');
      if (!code || !status || status === 408 || (status >= 500 && !refused) || (error instanceof ApiError && error.isNetworkError)) {
        return checkSend(current);
      }
      persist(current); // this try sent nothing; when an earlier one is unknown its mark stays, and is settled below
      if (mayPrepareAgain && code === 'prepare_again') return prepareAgain(current);
      if (current.sendPending) {
        // Both tries carry the same gift, so a refusal of the gift itself holds for the first one too. One made before the
        // gift was looked at (a wait, Stellar not read) does not: the first may have passed that point and still go out.
        if (![400, 404, 409].includes(status) && code !== 'bound_gifts_disabled') throw new Error(PUT_OFF);
        current = { ...current, sendPending: undefined };
        persist(current);
      }
      if (code === 'funding_required') {
        const latest = (error as { details?: { funding?: Funding } }).details?.funding;
        if (latest && allRequestedBack(latest)) {
          setAutoPay(false);
          setMoney(current.projectId, latest);
          return;
        }
      }
      if (errorCode(error) === 'design_changed') {
        const latest = await fetchProject(current.projectId);
        const issued = issuedGift(latest);
        if (issued) return markSent(current, issued, latest);
        const stored = latest.qrEvent;
        if (stored?.presentation) {
          persist({ ...current, note: stored.note ?? '', senderName: stored.senderName ?? '', presentation: stored.presentation });
        }
        throw error;
      }
      if (current.username && errorCode(error) === 'username_changed') {
        persist({ ...current, usernameRefused: 'send' });
        throw error;
      }
      if (errorCode(error) !== 'recipients_changed') throw error;
      const latest = await fetchProject(current.projectId);
      const emailed = issuedGift(latest);
      if (emailed) return markSent(current, emailed, latest);
      return showChanged(changedRecipients(latest, current) ?? serverRecipients(latest), latest);
    }
    if (turn !== reading.current) return;
    if (result?.sent !== 1) {
      return checkSend(current); // nothing new: it had been sent, so the read finds it
    }
    setFunding(result.funding);
    persist({ ...current, usernameRefused: undefined, sendPending: undefined, sent: { expiresAt: result.expiresAt ?? null } });
  };

  /** `first`: the gift's creation was never asked for, so the project it makes is new and nobody can have paid for it. */
  const advance = async (start: GiftDraft, first = false) => {
    reading.current++;
    setMoneyRead(first ? start.idempotencyKey : null); // read again below: until then nothing is said to be due
    setStep('Signing in with your wallet…');
    await ensureSession(start.owner);
    let current = start;
    if (!current.projectId) {
      setStep('Creating your gift…');
      const project = await createGiftProject({
        name: isBoundTo(current) ? 'Gift to a wallet' : `Gift for ${current.email}`,
        budget: current.amount,
        idempotencyKey: current.idempotencyKey,
      }).catch((error) => {
        setMoneyRead(null); // it may have been made all the same, and be paid for in Studio before the next try
        throw error;
      });
      current = { ...current, projectId: project.id };
      if (first) setMoneyRead(project.id);
      persist(current);
    }
    const projectId = current.projectId as string;
    readByPress.current = projectId;
    // Where the gift truly is, from the server: a reload can leave this browser's draft behind.
    const project = await fetchProject(projectId);
    setMoneyRead(projectId);
    setOwnerWallet(project.ownerWallet ?? null);
    const emailed = issuedGift(project);
    if (emailed) return markSent(current, emailed, project); // already sent: never prepare (or pay) again
    // Changed in Studio since this page showed it: stop before anything is prepared, paid or sent.
    const differs = changedRecipients(project, current);
    if (differs) return showChanged(differs, project);
    const known = project.funding;
    if (known && BigInt(known.fundedAtomic) > 0n) {
      // Money arrived: the look is fixed, so nothing is prepared again with the editor's design.
      setFunding(known);
      if (known.isFullyFunded) await send({ ...current, projectId });
      // Prepared for another amount: what is due is asked again first. What was paid may already cover the gift.
      else if (!preparedFor(known, current)) await prepareAgain({ ...current, projectId });
      return; // otherwise the payment step shows the rest due (and any payment still confirming)
    }
    if (project.recipients.length === 0) {
      setStep('Adding the recipient…');
      if (isBoundTo(current)) {
        // Bound to the wallet and the network the sender confirmed. The server refuses its own reasons here, before any money moves.
        const wallet = current.wallet as string;
        try {
          await addBoundRecipients(projectId, [{
            name: current.recipientName || shortAddress(wallet), amount: current.amount, wallet, network: current.network as string,
            ...(current.username ? { username: current.username } : {}),
          }]);
        } catch (error) {
          const code = errorCode(error);
          if (current.username && code === 'username_wallet_limit') {
            persist({ ...current, usernameRefused: 'limit' });
          } else if (current.username && ['usernames_disabled', 'username_not_verified', 'sole_signer_required'].includes(code ?? '')) {
            persist({ ...current, usernameRefused: 'disabled' }); // looking the name up again would change nothing
          } else if (current.username && ['username_changed', 'checked_session_required', 'not_checked', 'lookup_limit'].includes(code ?? '')) {
            persist({ ...current, usernameRefused: 'add' });
          }
          throw error;
        }
      } else {
        await addRecipients(projectId, [{ name: current.email, email: current.email, amount: current.amount }]);
      }
    }
    if (!current.recipientAdded) {
      current = { ...current, recipientAdded: true };
      persist(current);
    }
    setStep('Preparing the payment…');
    let prepared;
    try {
      prepared = await prepareStandardFunding(projectId, {
        presentation: current.presentation,
        note: current.note,
        senderName: current.senderName,
        timeZone: deviceTimeZone(),
      });
    } catch (error) {
      // The server refuses a new look only because the gift was already sent: that is proof it went out.
      if (errorCode(error) !== 'gift_sent') throw error;
      const latest = await fetchProject(projectId).catch(() => null);
      return markSent(current, (latest && issuedGift(latest)) ?? { expiresAt: null }, latest);
    }
    setMoney(projectId, prepared.funding);
    if (prepared.funding.isFullyFunded) await send({ ...current, projectId });
    else if (!preparedFor(prepared.funding, current)) await readAgain({ ...current, projectId });
    // The payment step asks the wallet straight away, as the continuation of this click, unless a payment
    // for this gift is already held (pending or unresolved): then only the sender's own click may pay.
    else if (!readPendingDeposit(projectId)) setAutoPay(true);
  };

  const checkAgain = () => run(async () => {
    if (!draft?.sendPending) return;
    setStep('Checking whether the gift was sent…');
    await ensureSession(draft.owner);
    await checkSend(draft);
  });

  /**
   * Sends the same gift of the same project once more while nothing is known of its first send. The server takes both under
   * the project's ledger lock and one of them makes the gift, whichever comes first, so this answer settles it.
   */
  const sendAgain = () => run(async () => {
    if (!draft?.projectId || !draft.sendPending) return;
    setStep('Signing in with your wallet…');
    await ensureSession(draft.owner);
    await send({ ...draft, projectId: draft.projectId });
  });

  /** Starts a new gift, or continues the started one with the (possibly changed) look. */
  const start = (form: GiftForm, presentation: Presentation) =>
    run(async () => {
      if (draft?.sendPending) return;
      if (!owner) throw new Error('Connect your wallet to send a gift.');
      // Another tab may have made this same gift's project while its answer was lost here. It is taken over, as the server
      // would answer the same key: with the first project, for as long as that exists.
      const stored = draft && !draft.projectId ? readGiftDraft(owner) : null;
      const madeElsewhere = stored && stored.idempotencyKey === draft?.idempotencyKey ? stored.projectId : undefined;
      const next: GiftDraft = draft
        ? { ...draft, ...(madeElsewhere ? { projectId: madeElsewhere } : {}), presentation, usernameRefused: undefined }
        : { ...form, presentation, owner, idempotencyKey: newIdempotencyKey('gift') };
      persist(next);
      setChanged(null);
      await advance(next, !next.projectId && (!draft || moneyRead === draft.idempotencyKey));
    });

  // The sender reviewed the same wallet without its name. A refused add still
  // needs a recipient. After a refused send only the server may clear the name.
  const confirmAddress = (presentation: Presentation) => run(async () => {
    if (!draft?.projectId || draft.sent || draft.sendPending || !draft.username || paymentPending) return;
    if (draft.usernameRefused === 'add' || draft.usernameRefused === 'disabled' || draft.usernameRefused === 'limit') {
      const next = { ...draft, presentation, username: undefined, usernameInput: undefined, usernameRefused: undefined };
      persist(next);
      return advance(next);
    }
    if (draft.usernameRefused !== 'send' || !funding?.isFullyFunded) return;
    await ensureSession(draft.owner);
    const current = { ...draft, projectId: draft.projectId, username: undefined, usernameInput: undefined,
      usernameRefused: undefined, walletOnly: true as const };
    persist(current);
    await send(current);
  });

  /** The gift was changed in Studio: take its recipient and amount as shown there; the sender then presses Continue. */
  const takeStudioVersion = () => {
    if (!draft || changed?.length !== 1) return;
    // A wallet is confirmed where it is entered: a gift bound in Studio, or bound here and changed there, is finished in Studio.
    if (isBoundTo(draft) || changed[0].wallet) return;
    persist({ ...draft, email: changed[0].email, amount: changed[0].amount });
    setChanged(null);
    setFunding(null); // funding is prepared again for the Studio amount when the sender continues
    setMoneyRead(null);
    setAutoPay(false);
    setError(null);
  };

  /** The sender chose Pay again: remembered with the gift, so its sent state can say where an earlier payment is found. */
  const markPaidAgain = () => {
    if (draft && !draft.paidAgain) persist({ ...draft, paidAgain: true });
  };

  /** The gift was changed in Studio: leave it there (it stays under Studio projects) and start a fresh one. */
  const startNewGift = () => {
    if (draft?.sendPending) return;
    if (draft?.projectId && !draft.sent && readPendingDeposit(draft.projectId)) return setError(HELD_PAYMENT);
    setChanged(null);
    setError(null);
    forget();
  };

  /**
   * The payment step recorded a deposit: email the gift once the project is fully
   * funded. The deposit answer carries the funding, so nothing is fetched again
   * (a failed refresh must never leave a stale "not funded" on screen).
   */
  const paid = (recorded?: Funding) =>
    run(async () => {
      if (!draft?.projectId || draft.sendPending) return;
      // Only what this tab shows counts. The stored draft is one per wallet and shared by every tab, so its sent mark
      // can be another gift's (this one would then be paid and never emailed). And when this gift was emailed from
      // another tab, the send below sends nothing new (the server answers "sent 0") and shows it here as emailed.
      if (draft.sent) return; // already emailed: a later record changes nothing
      reading.current++;
      const latest = recorded ?? (await fetchFunding(draft.projectId));
      setMoney(draft.projectId, latest);
      if (latest.isFullyFunded) await send({ ...draft, projectId: draft.projectId });
      else if (!preparedFor(latest, draft)) await readAgain({ ...draft, projectId: draft.projectId });
    });

  const forget = () => {
    if (draft?.sendPending) return;
    if (owner) clearGiftDraft(owner);
    setDraft(null);
    setKeptProject(null);
    setFunding(null);
    setAutoPay(false);
    setChanged(null);
  };

  /** After a gift was emailed: clear the builder for the next one (the gift stays in Studio). */
  const reset = () => {
    setError(null);
    forget();
  };

  /**
   * Abandons an unpaid gift. Its draft project is deleted so starting over leaves
   * nothing behind. Never while a payment for it is being confirmed, and the gift
   * is kept (to continue it) whenever the server refuses: it found a payment with
   * the gift's memo, or could not check Stellar for one.
   */
  const startOver = (checking?: string) =>
    run(async () => {
      if (draft?.sendPending) return;
      const target = draft?.sent ? undefined : draft?.projectId;
      if (!target) return forget();
      reading.current++;
      setKeptProject(null);
      if (checking) setStep(checking);
      if (readPendingDeposit(target)) {
        setKeptProject(target);
        throw new Error('A payment for this gift is being confirmed, so it cannot be started over. Check the payment first; it will not be paid twice.');
      }
      // A wallet request for this gift that nobody has answered yet (here or in another tab) has no stored payment
      // so far: deleting the gift now could leave its approval paying for a project that is gone (review P3).
      if (await paymentInProgress(target)) {
        setKeptProject(target);
        throw new Error(PAYMENT_IN_PROGRESS.gift);
      }
      try {
        await ensureSession(owner as string);
        await deleteGiftProject(target);
      } catch (error) {
        const refusal = deleteRefusal(error);
        // The check before deleting recorded a payment: the gift is funded, so it can simply be sent.
        if (refusal.funded) await fetchFunding(target).then((now) => setMoney(target, now), () => setFunding(null));
        setKeptProject(target);
        throw new Error(`The gift was not removed and stays under Studio projects, where you can finish it. ${refusal.message}`);
      }
      forget();
    });

  /**
   * Back to the form for another amount, by Start over's way: the server looks for a payment and removes the gift, and
   * only its yes ends this one. While it is asked, the payment step is gone from the page.
   */
  const changeAmount = () => startOver('Checking that nothing was paid for this gift…');

  let phase: SendPhase = 'idle';
  if (step) phase = 'working';
  else if (draft?.sent) phase = 'sent';
  else if (draft?.sendPending) phase = 'unknown';
  else if (draft && changed) phase = 'changed';
  else if (draft?.projectId && funding && !funding.isFullyFunded && preparedFor(funding, draft)) phase = 'paying';
  else if (draft) phase = 'resume';

  return {
    phase,
    draft,
    funding,
    /** What was paid for this gift is known: read from the server, or there is no project yet that could be paid. */
    moneyKnown: !draft || moneyRead === (draft.projectId ?? draft.idempotencyKey),
    ownerWallet,
    step,
    error,
    autoPay,
    /** The payment step used up the auto-start (it asks the wallet by itself at most once per click). */
    autoPayUsed: () => setAutoPay(false),
    /** The server's recipients, when the gift was changed in Studio (phase 'changed'). */
    changed,
    /** With them, the funds the project already holds (stroops), when above zero. */
    changedPaidAtomic: changed ? remainingFunds(funding) : null,
    /** The last gift emailed from this browser, for a small link back to it under the form. */
    lastGift,
    /** A payment for this gift may have reached Stellar and is not recorded yet: nothing may pay or start over. */
    paymentPending,
    startOverRefused: !!projectId && keptProject === projectId,
    checkAgain,
    sendAgain,
    /** The look can still change until money has arrived. */
    designLocked: !!draft?.sendPending || !!draft?.sent || (!!funding && BigInt(funding.fundedAtomic) > 0n),
    start,
    paid,
    reset,
    startOver,
    changeAmount,
    takeStudioVersion,
    startNewGift,
    markPaidAgain,
    confirmAddress,
  };
}
