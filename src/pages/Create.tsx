import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, Send, Layers3 } from 'lucide-react';
import { useDesign } from '@/components/gift/useDesign';
import { GiftViewer } from '@/components/gift/GiftViewer';
import { GiftProgress } from '@/components/gift/GiftProgress';
import { Preview } from '@/components/gift/GiftExperience';
import { DesignControls } from '@/components/gift/DesignControls';
import { finishes } from '@/components/gift/finish';
import SkinStudio from '@/components/SkinStudio/SkinStudio';
import { lockReason } from '@/components/SkinStudio/lockReason';
import { SkinSelect } from '@/components/gift/SkinSelect';
import { useSendGift } from '@/hooks/useSendGift';
import { useAuraRefreshAfterSend } from '@/components/studio/useAuraRefreshAfterSend';
import { useStudioAuthBootstrap } from '@/hooks/useStudioAuthBootstrap';
import { selectedSkins } from '@/lib/presentation';
import type { GiftForm } from '@/lib/giftDraft';
import { useNewWalletMinimum } from '@/lib/newWalletMinimum';
import {
  NOTE_MAX,
  SENDER_NAME_MAX,
  amountProblem,
  balanceWarning,
  emailProblem,
  newWalletWarning,
  senderNameProblem,
} from '@/lib/giftForm';
import { useWalletStore } from '@/stores/useWalletStore';
import { SIGNED_OUT_ELSEWHERE, useSignedOutElsewhere } from '@/lib/walletScope';
import { useNetworkName } from '@/hooks/useNetworkName';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useBalances } from '@/hooks/useBalances';
import { giftMade, giftsChanged, projectDeleted } from '@/lib/projectLists';
import { usePreferences } from '@/contexts/PreferencesContext.helpers';
import { validName } from '@/api/names.api';
import { useGiftUsername } from '@/components/boundGift/useGiftUsername';
import { GiftUsername } from '@/components/boundGift/GiftUsername';
import { FilledFromContact } from '@/components/contacts/FilledFromContact';
import { useGiftContact } from '@/hooks/useGiftContact';
import { BoundGiftConfirm } from '@/components/boundGift/BoundGiftConfirm';
import { isBoundTo, newWalletCaution, walletProblem } from '@/lib/boundGift';
import { normalizeAddress } from '@/lib/stellarAddress';
import { formatXlm, xlmToStroops } from '@/lib/stellarAmount';
import { formatExpiry } from '@/lib/formatTime';
import { NETWORK_PASSPHRASE } from '@/config/stellar';
import './create.css';
import './create-personal.css';

const EXPIRY_CHOICES = [
  [60, '1 hour'],
  [1440, '1 day'],
  [4320, '3 days'],
  [10080, '7 days'],
  [43200, '30 days'],
] as const;

// 0 = not chosen on this gift: the default from Settings stands (read when the page shows it, because the permission
// to read it arrives after the first render).
const BLANK: GiftForm = { amount: '5', email: '', senderName: '', note: '', expiresInMinutes: 0 };

export function Create() {
  const { state } = useLocation();
  const editor = useDesign(state?.presentation);

  // Signs in quietly where the wallet allows it, so Aura unlocks show and Send needs no extra prompt.
  useStudioAuthBootstrap();
  const owner = useWalletStore((s) => (s.connected && s.publicKey) || '') || null;
  const connecting = useWalletStore((s) => s.connecting);
  const signedOutElsewhere = useSignedOutElsewhere();
  const connect = useWalletStore((s) => s.connect);
  const sender = useSendGift(owner);
  const { draft } = sender;
  const design = draft && sender.designLocked ? draft.presentation : editor.design;
  // A sender who stays here after sending sees the points as soon as the gift is paid, as on the project page.
  useAuraRefreshAfterSend(sender.phase === 'sent' ? draft?.projectId : null);
  // What the lists of gifts hold is old once the gift of this page is made, sent or removed. One read for a whole send:
  // when the gift was sent, or when the page is left with a gift that was made and not sent.
  const queryClient = useQueryClient();
  const shown = useRef(draft);
  const unread = useRef(false);
  const removing = useRef<string | undefined>(undefined);
  useEffect(() => {
    const was = shown.current;
    shown.current = draft;
    if (!was || was === draft) return; // a gift of an earlier visit changes nothing
    if (!was.sent && draft?.sent) {
      unread.current = false;
      giftsChanged(queryClient);
    } else if (!was.projectId && draft?.projectId) {
      unread.current = true;
      giftMade(queryClient);
    } else if (!draft && was.projectId && was.projectId === removing.current) {
      unread.current = false;
      projectDeleted(queryClient, was.projectId);
    }
  }, [draft, queryClient]);
  useEffect(
    () => () => {
      if (unread.current) giftsChanged(queryClient);
      unread.current = false;
    },
    [queryClient],
  );
  const { preferences } = usePreferences();
  // Opened with "Send a gift" on a contact: its email or address fills the form in, nothing more. It waits here until a
  // gift is started from the form, so a gift that was not finished yet comes first.
  const [contact, setContact] = useGiftContact();
  const blank: GiftForm = { ...BLANK, email: contact?.email ?? '', wallet: contact?.wallet ?? undefined, recipientName: contact?.name };
  const firstDelivery = contact && !contact.email ? 'wallet' : 'email';
  const [entered, setForm] = useState<GiftForm>(blank);
  const form = { ...entered, expiresInMinutes: entered.expiresInMinutes || preferences.expiryMinutes };
  const [touched, setTouched] = useState(false);
  // Counts the presses on Send that found something missing: each goes to the first field that needs something, once its
  // message is on the page, so that both come into view and are read together.
  const [missing, setMissing] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const message = useId();
  useEffect(() => {
    const first = missing > 0 && formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"]');
    // A username that cannot receive the gift: its field belongs to the lookup, the message stands after it.
    const field = first && (first.role === 'alert' ? first.previousElementSibling?.querySelector('input') : first);
    if (!field) return;
    field.focus({ preventScroll: true });
    (field.closest('label') ?? field).scrollIntoView?.({ block: 'nearest' });
  }, [missing]);
  // The second half of a double press on a button must not select what now stands there. The document hears it: the
  // page is shorter once the form is gone, and the press can land beside this component.
  useEffect(() => {
    let onButton = false;
    const down = (event: MouseEvent) => {
      if (event.detail < 2) onButton = !!(event.target as Element).closest('button');
      else if (onButton) event.preventDefault();
    };
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, []);
  // "Change the amount" ended the started gift: the form is back for that one field.
  const toAmount = useRef(false);
  useEffect(() => {
    if (draft || !toAmount.current) return;
    toAmount.current = false;
    formRef.current?.querySelector<HTMLElement>('[data-testid="gift-amount"]')?.focus();
  }, [draft]);
  // Read while the form is on the page, so again after each gift, and when the sender comes back to it (perhaps from
  // adding XLM to the wallet). Unknown until an answer names it.
  const held = useBalances(draft ? null : owner);
  const readHeldAgain = useRef(held.readAgain);
  useEffect(() => {
    readHeldAgain.current = held.readAgain;
  });
  useEffect(() => {
    const back = () => readHeldAgain.current();
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, []);
  const [browse, setBrowse] = useState<number>();
  const [preview, showPreview] = useState(false);
  const knownMinimum = useNewWalletMinimum();
  const network = useNetworkName();
  // A gift to a wallet (feature 04) is offered only when the server says one can be made. A started gift follows
  // what it is (draft.wallet), never this setting.
  const { boundGifts } = useAppSettings();
  const [delivery, setDelivery] = useState<'email' | 'wallet'>(firstDelivery);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [addressReview, setAddressReview] = useState(false);
  const retryAdd = (draft?.usernameRefused === 'add' || draft?.usernameRefused === 'limit' || draft?.usernameRefused === 'disabled') && sender.phase === 'resume';
  const picker = useGiftUsername(retryAdd ? draft.usernameInput ?? draft.username : undefined);
  const username = picker.match?.name;
  const address = picker.current ? picker.match?.wallet ?? '' : normalizeAddress(form.wallet ?? '');
  const byWallet = boundGifts && delivery === 'wallet';
  const unnamed = byWallet && !!picker.current && !username;

  // A resumed gift shows the look it was started with.
  const restore = useRef(editor.useChoice);
  useEffect(() => {
    restore.current = editor.useChoice;
  });
  const draftLook = draft?.presentation;
  useEffect(() => {
    if (draftLook) restore.current(draftLook);
  }, [draftLook]);

  if (browse !== undefined && !draft)
    return (
      <SkinStudio
        initial={design}
        onReturn={(choice) => {
          if (choice) editor.useChoice(choice);
          setBrowse(undefined);
          requestAnimationFrame(() => window.scrollTo(0, browse));
        }}
      />
    );
  const values = draft ?? form;
  const toWallet = draft ? isBoundTo(draft) : byWallet;
  const problems = [
    amountProblem(values.amount),
    toWallet ? walletProblem(draft?.wallet ?? address, owner) : emailProblem(values.email),
    senderNameProblem(values.senderName),
  ];
  const valid = problems.every((p) => p === null);
  // Those the form says, by the id of their message: it stands under its field and describes it to a screen reader.
  const said = [touched || !!form.amount, byWallet ? (touched || !!address) && !unnamed : touched, touched].map((shown, i) =>
    shown && problems[i] ? `${message}${i}` : undefined,
  );
  const warning = newWalletWarning(values.amount, knownMinimum);
  const balanceKnown = !!owner && held.readFor === owner && !held.err && (held.unfunded || held.balances.length > 0);
  const tooMuch = balanceWarning(values.amount, balanceKnown ? held.xlm : null);
  const locked = selectedSkins(design).find((id) => !editor.available.includes(id));
  // Signed out, every design that needs points reads as locked. The gift still goes on: its button signs in, and the
  // server decides with the points it knows.
  const stopped = editor.aura.status === 'signed-out' ? undefined : locked;
  const lockNote = locked && (
    <>
      <b>
        {finishes[locked].name}: {lockReason(editor.aura, locked)}
      </b>
      {stopped && 'Choose an unlocked finish to send this gift.'}
    </>
  );
  // Until money arrives the look can still change, for example after a locked one was refused.
  const designOpen = !draft || (sender.phase === 'resume' && !sender.designLocked);
  if (preview)
    return (
      <Preview
        close={() => showPreview(false)}
        design={design}
        amount={amountProblem(values.amount) ? undefined : values.amount}
        asset="XLM"
        message={values.note}
        senderName={values.senderName || undefined}
      />
    );
  const set = (field: keyof GiftForm) => (value: string | number) => setForm((f) => ({ ...f, [field]: value }));
  const send = () => {
    setTouched(true);
    if (!valid) return setMissing((n) => n + 1);
    if (stopped) return;
    // To a wallet: nothing is created until the sender has seen the network and the whole address, and confirmed.
    if (byWallet) return setConfirming(username ?? '');
    setContact(undefined);
    void sender.start(form, design);
  };
  const confirmWallet = async () => {
    // Catch visibility changes before even creating an empty project. The
    // add route still performs the authoritative check under its own lock.
    if (username && !await picker.find(true)) {
      setConfirming(null);
      return;
    }
    setConfirming(null);
    setContact(undefined);
    void sender.start(
      { ...form, email: '', wallet: address, network: NETWORK_PASSPHRASE, recipientName: form.recipientName?.trim() || undefined,
        ...(username ? { username, usernameInput: picker.current?.text } : {}) },
      design,
    );
  };
  // A gift that is left (sent, or kept in Studio) takes what was typed for it along: a quick press on the form that
  // comes back must not send to the last recipient again. Start over keeps the form, because there the gift is removed.
  const blankThen = (leave: () => void) => () => {
    toAmount.current = false;
    setForm(blank);
    setTouched(false);
    setDelivery(firstDelivery);
    setConfirming(null);
    setAddressReview(false);
    picker.edit(undefined);
    removing.current = undefined; // it is kept in Studio
    leave();
  };
  // The form is filled from the gift itself (also after a reload), and shown only once the server has removed that gift.
  // A username is looked up again: its answer holds for the gift it was confirmed for.
  const changeAmount = async () => {
    if (!draft) return;
    const { amount, email, senderName, note, expiresInMinutes, recipientName } = draft;
    const name = picker.enabled ? draft.usernameInput ?? draft.username : undefined;
    setForm({ amount, email, senderName, note, expiresInMinutes, recipientName, wallet: name ? undefined : draft.wallet });
    setDelivery(isBoundTo(draft) ? 'wallet' : 'email');
    picker.edit(name);
    toAmount.current = true;
    removing.current = draft.projectId;
    await sender.changeAmount();
  };
  const startOver = (checking?: string) => {
    removing.current = draft?.projectId;
    return sender.startOver(checking);
  };
  const progress = { ...sender, changeAmount, startOver, reset: blankThen(sender.reset), startNewGift: blankThen(sender.startNewGift) };
  const expiryChoice = EXPIRY_CHOICES.find(([minutes]) => minutes === form.expiresInMinutes)?.[1] ?? `${form.expiresInMinutes} minutes`;

  const canReviewAddress = draft?.usernameRefused === 'send' && sender.phase === 'resume' &&
    sender.funding?.isFullyFunded && !sender.paymentPending && draft.network === NETWORK_PASSPHRASE;
  const retryByAddress = retryAdd && (!picker.enabled || draft.usernameRefused === 'disabled');
  const addressAvailable = boundGifts && draft?.network === NETWORK_PASSPHRASE && !sender.paymentPending;
  const limited = retryAdd && draft.usernameRefused === 'limit' && !retryByAddress && addressAvailable && !stopped;
  const reviewingAddress = addressReview && (canReviewAddress || limited || (retryByAddress && addressAvailable));
  const retryMatches = retryAdd && !reviewingAddress && !retryByAddress && !!username && username === draft.username && address === draft.wallet && picker.match?.network === draft.network;

  return (
    <div className="nv-create ng-personal-create">
      <header className={draft ? 'nv-title' : 'nv-create-banner'}>
        <h1>{draft ? 'Your gift' : <>Create <span>a gift</span></>}</h1>
      </header>
      {draft && contact && (
        <p role="status" data-testid="gift-contact-waits" className="nv-create-note">
          This gift is not finished. After it, the form is filled in for {contact.name}.
        </p>
      )}
      <div className="nv-showcase nv-compose nv-sender">
        {draft && (reviewingAddress || (retryMatches && confirming === username)) ? (
          <section className="nv-panel nv-form">
            <BoundGiftConfirm
              recipients={[{ wallet: draft.wallet!, name: draft.recipientName, verifiedName: retryMatches ? username : undefined, amount: formatXlm(xlmToStroops(draft.amount)) }]}
              networkLabel={network.label}
              expiry={`${draft.expiresInMinutes} minutes after you send it`}
              caution={newWalletCaution([draft.amount], knownMinimum, canReviewAddress ? 'send' : 'confirm')}
              onBack={() => { setAddressReview(false); setConfirming(null); }}
              onConfirm={() => {
                setAddressReview(false);
                setConfirming(null);
                if (retryMatches) void sender.start(draft, design);
                else void sender.confirmAddress(design);
              }}
            />
          </section>
        ) : draft && !draft.username ? (
          <GiftProgress sender={progress} draft={draft} localMail={network.kind === 'simulated'} continueDisabled={!!stopped} continueWhy={stopped && lockNote}
            onContinue={() => !stopped && sender.start(draft, design)} />
        ) : draft ? (
          <div className="space-y-3">
            <p data-testid="gift-confirmed-username" className="nv-create-note">
              Username confirmed at review: {draft.username} · {draft.wallet}
            </p>
            {retryByAddress ? (
              <p role="status" className="nv-create-note">{addressAvailable
                ? 'This username cannot be used now. Review the same wallet address to continue without a username.'
                : 'Wallet gifts are unavailable for this draft. Open it in Studio or start over when available.'}</p>
            ) : retryAdd && (
              <section className="nv-panel nv-form">
                <p>Look up the same username again, or start over to change the recipient.</p>
                <GiftUsername picker={picker} />
              </section>
            )}
            <GiftProgress sender={progress} draft={draft} localMail={network.kind === 'simulated'}
              continueDisabled={!!stopped || (retryAdd && (retryByAddress ? !addressAvailable : !retryMatches))}
              continueWhy={stopped && lockNote}
              continueLabel={retryByAddress ? 'Review wallet address' : undefined}
              onContinue={() => {
                if (stopped) return;
                if (!retryAdd) return sender.start(draft, design);
                if (retryByAddress) setAddressReview(true);
                else if (retryMatches) setConfirming(username);
              }} />
            {(canReviewAddress || limited) && (
              <button type="button" className="nv-button" data-testid="gift-review-address" onClick={() => setAddressReview(true)}>
                Review the same wallet without the username
              </button>
            )}
          </div>
        ) : confirming === (username ?? '') && byWallet && valid ? (
          <section className="nv-panel nv-form" aria-live="polite">
            <BoundGiftConfirm
              recipients={[{ wallet: address, verifiedName: username, name: form.recipientName?.trim() || null, amount: formatXlm(xlmToStroops(form.amount)) }]}
              networkLabel={network.label}
              expiry={`${expiryChoice} after you send it (about ${formatExpiry(new Date(Date.now() + form.expiresInMinutes * 60_000).toISOString())})`}
              caution={newWalletCaution([form.amount], knownMinimum, 'confirm')}
              busy={picker.busy}
              onConfirm={confirmWallet}
              onBack={() => setConfirming(null)}
            />
          </section>
        ) : (
          <form
            ref={formRef}
            className="nv-panel nv-form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              send();
            }}
          >
            {sender.lastGift && (
              <p data-testid="gift-last" className="nv-hint">
                {sender.lastGift.amount
                  ? `Your last gift, ${sender.lastGift.amount} XLM to ${sender.lastGift.email}, is under `
                  : 'Your last gift was sent. See '}
                <Link to={`/studio/projects/${sender.lastGift.projectId}`}>Studio projects</Link>.
                {sender.lastGift.designName && ` Design: ${sender.lastGift.designName}.`}
              </p>
            )}
            {contact && <FilledFromContact contact={contact} wallet={byWallet && !picker.current ? form.wallet : undefined} />}
            <fieldset disabled={sender.phase === 'working'}>
              <div className="nv-pair">
                <label>
                  Amount (XLM)
                  <input
                    type="text"
                    inputMode="decimal"
                    data-testid="gift-amount"
                    value={form.amount}
                    required
                    maxLength={22}
                    aria-invalid={!!problems[0]}
                    aria-describedby={said[0] ?? (tooMuch ? `${message}held` : undefined)}
                    onFocus={held.readAgain}
                    onChange={(e) => set('amount')(e.target.value.trim())}
                  />
                </label>
                <label>
                  Link expires in
                  <select value={form.expiresInMinutes} onChange={(e) => set('expiresInMinutes')(+e.target.value)}>
                    {EXPIRY_CHOICES.map(([value, text]) => (
                      <option key={value} value={value}>
                        {text}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {said[0] && <p role="alert" id={said[0]}>{problems[0]}</p>}
              {tooMuch && (
                <p className="nv-muted" data-testid="gift-balance-warning" id={`${message}held`}>
                  {tooMuch}
                </p>
              )}
              {warning && (
                <p className="nv-muted" data-testid="gift-min-warning">
                  {warning}
                </p>
              )}
              {boundGifts && (
                <label>
                  How it reaches them
                  <select data-testid="gift-delivery" aria-describedby={byWallet ? `${message}only` : undefined} value={delivery} onChange={(e) => setDelivery(e.target.value === 'wallet' ? 'wallet' : 'email')}>
                    <option value="email">By email: a personal link</option>
                    <option value="wallet">To a wallet</option>
                  </select>
                </label>
              )}
              {byWallet && (
                <p className="nv-muted" data-testid="gift-wallet-only" id={`${message}only`}>
                  Only that wallet can open and collect the gift.
                </p>
              )}
              {byWallet ? (
                <>
                  <GiftUsername picker={picker}>
                    <label>
                      Recipient&apos;s Stellar address
                      <input
                        type="text"
                        data-testid="gift-wallet"
                        value={form.wallet ?? ''}
                        required
                        autoComplete="off"
                        spellCheck={false}
                        aria-invalid={(touched || !!form.wallet) && !!problems[1]}
                        aria-describedby={said[1]}
                        onChange={(e) => set('wallet')(e.target.value.trim())}
                        placeholder="G… (56 characters)"
                      />
                    </label>
                  </GiftUsername>
                  {said[1] && (
                    <p role="alert" id={said[1]}>
                      {problems[1]}
                      {picker.enabled && !picker.current && validName(form.wallet ?? '') && ' For a username, choose “Use a username” above.'}
                    </p>
                  )}
                  <label>
                    Recipient&apos;s name <span>Optional, for your own record</span>
                    <input
                      type="text"
                      data-testid="gift-recipient-name"
                      value={form.recipientName ?? ''}
                      maxLength={100}
                      autoComplete="off"
                      onChange={(e) => set('recipientName')(e.target.value)}
                    />
                  </label>
                </>
              ) : (
                <>
                  <label>
                    Recipient email
                    <input
                      type="email"
                      data-testid="gift-email"
                      value={form.email}
                      required
                      autoComplete="off"
                      aria-invalid={touched && !!problems[1]}
                      aria-describedby={said[1]}
                      onChange={(e) => set('email')(e.target.value)}
                      placeholder="We email them a personal link"
                    />
                  </label>
                  {said[1] && <p role="alert" id={said[1]}>{problems[1]}</p>}
                </>
              )}
              <label>
                Your name <span>Shown to the recipient</span>
                <input
                  type="text"
                  data-testid="gift-sender-name"
                  value={form.senderName}
                  required
                  maxLength={SENDER_NAME_MAX}
                  aria-invalid={touched && !!problems[2]}
                  aria-describedby={said[2]}
                  onChange={(e) => set('senderName')(e.target.value)}
                />
              </label>
              {said[2] && <p role="alert" id={said[2]}>{problems[2]}</p>}
              <label>
                Message <span>Optional</span>
                <textarea
                  data-testid="gift-note"
                  maxLength={NOTE_MAX}
                  value={form.note}
                  onChange={(e) => set('note')(e.target.value)}
                  placeholder="Write a personal note…"
                  rows={4}
                />
              </label>
              {/* The page was mounted afresh when the wallet left in another tab: say why the form is empty, and what is kept. */}
              {!owner && signedOutElsewhere && (
                <p data-testid="gift-signed-out-why" role="status" className="nv-muted">
                  {SIGNED_OUT_ELSEWHERE} This form was cleared. A gift you had already started sending is kept: connect the same wallet to continue it.
                </p>
              )}
              {sender.error && <p role="alert">{sender.error}</p>}
              <p className="nv-muted">
                <span data-testid="gift-network">{network.kind === 'mainnet' ? '' : `${network.label} · `}</span>
                {byWallet
                  ? 'You approve one payment in your wallet, then you get a link to share with your recipient. Only their wallet can open it and collect the gift. If they do not, you can take it back.'
                  : 'You approve one payment in your wallet, then we email your recipient a personal link to collect the gift. If they do not, you can take it back.'}
              </p>
              {/* Why the button below cannot be pressed. */}
              {owner && (stopped || unnamed) && (
                <div className="nv-lock" data-testid="gift-send-why">
                  {stopped ? lockNote : 'Look up the username above before you send this gift.'}
                </div>
              )}
              <div className="nv-actions">
                {/* Two buttons with their own keys: a wallet that connects within the press (the simulation's own) must
                    not turn the pressed "Connect" into "Send gift" under the finger, which submitted the form. */}
                {owner ? (
                  <button key="send" className="nv-button" type="submit" data-testid="gift-send" disabled={!!stopped || unnamed}>
                    <Send size={16} />
                    Send gift
                  </button>
                ) : (
                  <button
                    key="connect"
                    className="nv-button"
                    type="button"
                    data-testid="gift-connect"
                    disabled={connecting}
                    onClick={() => void connect()}
                  >
                    {connecting ? 'Connecting…' : 'Connect your wallet to send'}
                  </button>
                )}
              </div>
            </fieldset>
          </form>
        )}
        {draft?.sentTo?.length !== 0 && <aside className="nv-panel nv-config nv-draft" aria-label="Live preview">
          <div className="nv-finish">
            <h2>Live preview</h2>
            {!draft && (
              <button
                className="nv-link"
                type="button"
                onClick={() => {
                  setBrowse(window.scrollY);
                  window.scrollTo(0, 0);
                }}
              >
                <Layers3 size={16} /> Browse Gift Studio
              </button>
            )}
          </div>
          <GiftViewer design={design} editor={designOpen ? editor : undefined} />
          <div className="nv-draft-summary">
            <strong>{amountProblem(values.amount) ? 'Enter an amount' : values.amount + ' XLM'}</strong>
            {values.note && <span>{values.note}</span>}
          </div>
          {locked && (
            <div className="nv-lock" data-testid="gift-lock-reason">
              {lockNote}
            </div>
          )}
          {designOpen && (
            <>
              <fieldset disabled={sender.phase === 'working'} className="nv-draft-options">
                <SkinSelect editor={editor} />
                <DesignControls editor={editor} />
                <button type="button" className="nv-button secondary" onClick={() => showPreview(true)}>
                  <Eye size={17} />
                  Preview recipient experience
                </button>
              </fieldset>
              <p className="nv-muted">Changes apply to this gift only.</p>
            </>
          )}
        </aside>}
      </div>
    </div>
  );
}
