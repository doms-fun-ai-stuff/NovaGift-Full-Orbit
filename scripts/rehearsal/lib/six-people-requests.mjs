// The six people's acts by request, without a browser: each sends what their page would send, in the same order, from
// the web origin and from one address, as six people in one room. A press is made once. Nothing here is asked a second
// time after a refusal; only a read is repeated, to see a payment settle, and each such wait has a limit. The one exception
// is the page's own: after a conversion it waits, once, for the server's next look at the ledger (okAfterTheLook).
// What a step looks at is only whether that step worked. Whether the money is right is the observer's to say. By request
// nobody sees a page, so the record's "said" stays empty here.
import { randomUUID } from 'node:crypto';
import { StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import { stroops } from './six-people-usdc.mjs';

const XLM = 10_000_000n;
const GIFT_XLM = 3;
const GIFT_ATOMIC = String(BigInt(GIFT_XLM) * XLM);
const EVENT_GUESTS = 3;
const HOUR = 3_600_000;
const CONFIRMED_LIMIT_MS = 60_000;
/** The recipient's own page is read at most 30 times in five minutes for one gift, so a wait there asks every 2.5 s. */
const LOOK_AGAIN_MS = 2500;
/** The longest wait for a look at the ledger that the project page spends itself (LOOK_WAIT_MAX_MS in its two payment hooks). */
const LOOK_PUT_OFF_MS = 20_000;
/** The first, free design of each family; the gifts take them in turn. */
const FREE = [['wax', 'signature', 5], ['heirloom', 'heirloom', 3], ['present', 'vaporwave', 3], ['card', 'iceglass', 3]].map(([wrap, skin, assetVersion]) => ({ version: 1, assetVersion, skin, wrap, reveal: 'unfold', celebration: 'confetti' }));
const HOLO_BLUE = { version: 1, assetVersion: 3, skin: 'holoBlue', wrap: 'wax', reveal: 'unfold', celebration: 'starlight' };

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
function must(condition, otherwise) {
  if (!condition) throw new Error(otherwise);
}

/**
 * `world`: { web, horizon, network, people: { name: { keys, email, username? } }, helper: { keys }, run, pace, creations,
 * record, waited(why, ms), ledger (balance, usdc, friendbot, pay, submit), mail (waitFor), rigNow, moveClock, payoutsMade (paid), payoutsBooked (in any state), busyEvening }.
 */
export function requestHands(world) {
  const { web, network, people, helper, run, pace, record, ledger, mail } = world;
  const gifts = new Map(); // by project name: { id, recipientId?, link?, token?, replyKey?, key, due }
  const events = new Map(); // by 'EA' or 'EB': { id, eventId, codes, spot?, key, endAt }
  const drafts = new Map(); // by person: { id, saved }
  const words = (person) => ({ note: 'A test note from ' + person + ', number ' + ++notes, senderName: person + ' (test persona)', presentation: FREE[notes % FREE.length] });
  let notes = 0;
  let theirs = null; // what each person had before the last day passed

  /** One request. The session is the person's own; without a person it is a visitor who is not signed in. */
  async function ask(person, method, path, { body, headers = {}, turns = 0 } = {}) {
    const session = person && people[person].session;
    if (method === 'GET' && session && /^\/api\/(?:qr|outbox)\/projects/.test(path)) await pace.studioRead();
    const answered = turns ? await world.creations(turns) : () => {};
    try {
      const res = await fetch(web + path, {
        method,
        headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(session ? { authorization: 'Bearer ' + session } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    } finally {
      answered();
    }
  }
  function accepted(what, answer) {
    must(answer.status >= 200 && answer.status < 300, what + ' was answered ' + answer.status + (answer.body.error ? ' ' + answer.body.error : '') + (answer.body.message ? ': ' + answer.body.message : ''));
    return answer.body;
  }
  /** A request that has to be accepted. */
  const ok = async (what, ...request) => accepted(what, await ask(...request));
  /**
   * The server looks at the ledger for one project and wallet every 15 seconds at most, and a conversion and the payment after
   * it both need a look. The page spends the wait that the answer names itself, once, and asks again. So does this.
   */
  async function okAfterTheLook(what, ...request) {
    const answer = await ask(...request);
    const ms = answer.status === 429 && answer.body.error === 'look_throttled' ? answer.body.retryAfterSeconds * 1000 : NaN;
    if (!(ms <= LOOK_PUT_OFF_MS)) return accepted(what, answer);
    world.waited('as the page does: the server looks at the ledger for one project every 15 seconds at most', ms);
    await pause(ms);
    return ok(what, ...request);
  }
  /** Reads until `settled` says so, or fails saying what it waited for. */
  async function until(what, read, settled, limitMs = CONFIRMED_LIMIT_MS) {
    const deadline = Date.now() + limitMs;
    for (;;) {
      const seen = await read();
      if (settled(seen)) return seen;
      must(Date.now() <= deadline, 'waited ' + limitMs / 1000 + ' s for ' + what);
      await pause(LOOK_AGAIN_MS);
    }
  }
  const project = (person, id) => ok('reading the project', person, 'GET', '/api/qr/projects/' + id);
  const created = async (person, name, budget) => (await ok('creating the project', person, 'POST', '/api/qr/projects', { body: { name, assetCode: 'XLM', budget: String(budget) }, headers: { 'Idempotency-Key': randomUUID() }, turns: 1 })).project.id;

  // ---------------------------------------------------------------- paying, as the funding panel does it
  /** The server prepares and reserves the one payment of a project; the panel keeps the same key for it. */
  async function prepared(person, of) {
    must(of.due && of.due !== '0', 'nothing is due on this project, so there is nothing to approve');
    const answer = await (of.converted ? okAfterTheLook : ok)('preparing the payment', person, 'POST', '/api/qr/projects/' + of.id + '/deposits/prepare', { body: { expectedDueAtomic: of.due }, headers: { 'Idempotency-Key': of.key } });
    must(answer.xdr && answer.attempt?.txHash, 'the prepared payment carries no transaction');
    return answer;
  }
  async function fund(person, of, note) {
    const offer = await prepared(person, of);
    const tx = TransactionBuilder.fromXDR(offer.xdr, network);
    note.asked_wallet += 1;
    tx.sign(people[person].keys);
    const again = await prepared(person, of); // the panel asks once more after the approval, before anything is sent
    must(again.attempt.txHash === offer.attempt.txHash, 'the server no longer stands behind the payment that was approved');
    const hash = await ledger.submit(tx);
    must(hash === offer.attempt.txHash, 'another payment than the prepared one reached the ledger');
    // The panel posts the hash; "not on the ledger yet" is the one answer it asks again after.
    const recorded = await until('the payment to be found on the ledger', () => ask(person, 'POST', '/api/qr/projects/' + of.id + '/deposits', { body: { txHash: hash } }), ({ status }) => status !== 404);
    must(recorded.status === 200, 'recording the payment was answered ' + recorded.status + ' ' + (recorded.body.error ?? ''));
    must(recorded.body.funding.isFullyFunded === true && recorded.body.funding.shortfallAtomic === '0', 'the project is not fully funded after its one payment');
    note.observed = 'one approval, one payment, funded on the first press';
  }
  /**
   * The first of two approvals for an event that is paid from USDC: Sam turns USDC into exactly the XLM due, from his own wallet
   * into his own wallet. The event is funded only by the second, the ordinary payment.
   */
  async function convert(person, of, note) {
    const { keys } = people[person];
    const wallet = keys.publicKey();
    const at = '/api/qr/projects/' + of.id + '/funding';
    const { conversion: offered } = (await ok('reading the funding', person, 'GET', at)).funding;
    must(offered?.eligible, 'the project does not offer to be paid from USDC' + (offered?.reason ? ': ' + offered.reason : ''));
    const before = await ledger.usdc(wallet);
    const { code, issuer } = offered.sourceAsset;
    const { attempt: quote } = await okAfterTheLook('asking for a quote', person, 'POST', at + '/conversions/quote', { body: { expectedDueAtomic: of.due, sourceAsset: { code, issuer } }, headers: { 'Idempotency-Key': randomUUID() } });
    must(quote.destAtomic === of.due, 'the quote is not for exactly the XLM that is due');
    const prepare = () => okAfterTheLook('preparing the conversion', person, 'POST', at + '/conversions/' + quote.id + '/prepare', { body: {}, headers: { 'Idempotency-Key': of.key } });
    const offer = await prepare();
    const tx = TransactionBuilder.fromXDR(offer.xdr, network);
    const [swap, ...others] = tx.operations;
    must(others.length === 0 && swap.type === 'pathPaymentStrictReceive' && tx.source === wallet && (swap.source ?? wallet) === wallet && swap.destination === wallet && swap.destAsset.isNative()
      && String(stroops(swap.destAmount)) === of.due && String(stroops(swap.sendMax)) === quote.sendMaxAtomic, 'the wallet is asked for something else than the quote');
    note.asked_wallet += 1;
    tx.sign(keys);
    must((await prepare()).attempt.txHash === offer.attempt.txHash, 'the server no longer stands behind the conversion that was approved'); // asked once more, as for a payment
    must((await ledger.submit(tx)) === offer.attempt.txHash, 'another conversion than the prepared one reached the ledger');
    const confirm = () => ok('looking for the conversion', person, 'POST', at + '/conversions/' + quote.id + '/confirm', { body: {}, headers: { 'Idempotency-Key': of.key } });
    const { attempt, funding } = await until('the conversion to be found on the ledger', confirm, ({ attempt: now }) => now.state !== 'PREPARED');
    must(attempt.state === 'CONVERTED', 'the conversion ended as ' + attempt.state + (attempt.failureCode ? ': ' + attempt.failureCode : ''));
    must(funding.shortfallAtomic === of.due, 'the conversion alone changed what is due');
    must(before - (await ledger.usdc(wallet)) <= BigInt(quote.sendMaxAtomic), 'the conversion took more USDC than the quote allows');
    of.converted = true;
    note.observed = 'one approval; exactly the XLM due is in his own wallet, for no more USDC than the quote allows, and the event still waits for its money';
  }

  // ---------------------------------------------------------------- a gift to one person
  const giftOf = (step) => gifts.get(step.gift.project);
  /** The recipient's entry: a gift to a wallet is bound to it (by username when they have one), an emailed one names the inbox. */
  async function recipientOf(from, to, kind) {
    const amount = String(GIFT_XLM);
    if (kind === 'email') return { name: to, email: people[to].email, amount };
    if (!people[to].username) return { name: to, amount, wallet: people[to].keys.publicKey(), network };
    const match = await ok('looking up the username', from, 'POST', '/api/names/lookup', { body: { name: people[to].username } });
    must(match.wallet === people[to].keys.publicKey(), 'the username names another wallet');
    return { name: match.name, amount, wallet: match.wallet, network: match.network, username: match.name };
  }
  /** A gift to a username makes the server look its wallet up. */
  const lookFor = (to, send) => (to.some(({ username }) => username) ? pace.accountLook(send) : send());
  const expectedOf = ({ email, wallet, username }) => ({ email: email ?? '', amountAtomic: GIFT_ATOMIC, ...(wallet ? { wallet, network, ...(username ? { username } : {}) } : {}) });
  async function prepareFunding(person, of, design) {
    const answer = await ok('preparing the gift', person, 'POST', '/api/qr/projects/' + of.id + '/standard/prepare', { body: design });
    of.due = answer.funding.shortfallAtomic;
    of.shown = { note: answer.note ?? '', senderName: answer.senderName ?? '', presentation: answer.presentation };
    return answer;
  }
  /** The recipient of a gift to a wallet, reading its link. */
  const readBound = (step, person = step.gift.to) => ok('opening the gift', person, 'GET', '/api/bound-gifts/' + giftOf(step).locator);
  const readPass = (token, person) => ok('opening the link of the email', person, 'GET', '/api/qr/passes/' + token);

  /** The captured email with a link to collect, and the token in it. It stays in memory. */
  async function passFromMail(to, since) {
    const pass = await mail.waitForPass(people[to].email, since);
    must(pass, 'waited for the email with the link, and it did not come');
    return pass;
  }
  async function collectPass(person, of, note) {
    const booked = await ok('collecting', person, 'POST', '/api/qr/passes/' + of.token + '/redeem', { body: { wallet: people[person].keys.publicKey(), receiveAsset: 'XLM' } });
    of.replyKey = booked.replyKey;
    const receipt = await until('the payment to be confirmed', () => readPass(of.token, person), ({ payout }) => ['confirmed', 'failed'].includes(payout?.status));
    must(receipt.payout.status === 'confirmed', 'the payment failed');
    must(receipt.payout.destination === people[person].keys.publicKey(), 'the payment went to another wallet');
    of.payoutId = receipt.payout.id;
    note.observed = "confirmed, to the recipient's own wallet";
  }

  const giftHands = {
    async create(step) {
      const { gift, person } = step;
      if (gift.kind === 'standard') {
        const of = gifts.get(gift.project);
        const answer = await prepareFunding(person, of, of.design);
        must(answer.recipients === gift.to.length && of.due === String(BigInt(GIFT_ATOMIC) * BigInt(gift.to.length)), 'the draft does not hold one gift for each of the two');
        return;
      }
      const to = await recipientOf(person, gift.to, gift.kind);
      const of = { id: await created(person, 'Gift for ' + (gift.kind === 'email' ? people[gift.to].email : gift.to), GIFT_XLM), key: randomUUID(), to: [to], design: words(person) };
      record.keepOut(of.design.note);
      record.project(gift.project, of.id);
      gifts.set(gift.project, of);
      await lookFor([to], () => ok('adding the recipient', person, 'POST', '/api/recipients/bulk', { body: { projectId: of.id, recipients: [to] } }));
      await prepareFunding(person, of, of.design);
      must(of.due === GIFT_ATOMIC, 'the amount due is not one gift');
    },
    async decline(step, note) {
      const before = await ledger.balance(people[step.person].keys.publicKey());
      await prepared(step.person, giftOf(step));
      note.asked_wallet = 1;
      note.outcome = 'refused';
      must((await ledger.balance(people[step.person].keys.publicKey())) === before, 'something left the wallet although the approval was declined');
      note.observed = 'the wallet was asked and said no; its balance is the same';
    },
    fund: (step, note) => fund(step.person, giftOf(step), note),
    async send(step, note) {
      const { gift, person } = step;
      const of = giftOf(step);
      const since = new Date();
      const body = { expiresInMinutes: gift.minutes ?? 10_080, expected: of.to.map(expectedOf), expectedDesign: of.shown }; // as the sender sees it
      const sent = await lookFor(of.to, () => ok('sending', person, 'POST', '/api/qr/projects/' + of.id + '/standard/send', { body }));
      must(sent.sent === of.to.length, 'another number of gifts was sent than there are recipients');
      if (gift.kind !== 'bound') {
        of.tokens = Object.fromEntries(await Promise.all([gift.to].flat().map(async (to) => [to, await passFromMail(to, since)])));
        note.observed = of.to.length + ' email' + (of.to.length > 1 ? 's' : '') + ' with a link to collect';
        return;
      }
      const { gifts: list } = await ok("reading the sender's record", person, 'GET', '/api/bound-gifts/sent/' + of.id);
      must(list.length === 1 && list[0].status === 'ISSUED' && list[0].wallet === people[gift.to].keys.publicKey(), "the sender's record does not show one gift for the recipient's wallet");
      of.locator = list[0].link.split('/').pop();
      note.observed = 'sent once; the sender has a link to share';
    },
    async open(step, note) {
      const seen = await readBound(step);
      must(seen.access === 'recipient' && seen.canCollect === true && !seen.payout, 'the recipient does not see a gift that can be collected');
      note.observed = 'the gift is there and nothing was collected by looking';
    },
    async leave(step, note) {
      note.observed = 'by request there is no page to leave: nothing was asked of the server';
    },
    open_again: (step, note) => giftHands.open(step, note),
    async collect(step, note) {
      const { gift, person } = step;
      const of = giftOf(step);
      if (gift.kind !== 'bound') {
        const own = { token: of.tokens[person] };
        await readPass(own.token, person);
        await collectPass(person, own, note);
        of.collected = { ...of.collected, [person]: own };
        return;
      }
      await readBound(step);
      await ok('collecting', person, 'POST', '/api/bound-gifts/' + of.locator + '/collect', { body: { wallet: people[person].keys.publicKey() } });
      const seen = await until('the payment to be confirmed', () => readBound(step), ({ payout }) => ['confirmed', 'failed'].includes(payout?.status));
      must(seen.payout.status === 'confirmed' && seen.payout.destination === people[person].keys.publicKey(), "the payment is not confirmed to the recipient's own wallet");
      note.observed = "confirmed, to the recipient's own wallet";
    },
    async reply(step, note) {
      const { gift, person } = step;
      const of = giftOf(step);
      const text = 'Thank you, from ' + person + ', number ' + ++notes;
      record.keepOut(text);
      const own = of.collected?.[person];
      const before = (await thanksOf(gift.from)).recentNotifications.length;
      const answer = gift.kind === 'bound'
        ? await ok('sending the thank-you', person, 'POST', '/api/bound-gifts/' + of.locator + '/reply', { body: { text } })
        : await ok('sending the thank-you', null, 'POST', '/api/thanks/gifts/' + encodeURIComponent(own.payoutId), { body: { text }, headers: { authorization: 'GiftReply ' + own.replyKey } });
      must(answer.created === true, 'the thank-you was not saved as a new one');
      const { recentNotifications: thanks } = await thanksOf(gift.from);
      must(thanks.length === before + 1 && !thanks[0].read, 'the sender does not have one new thank-you for it');
      note.observed = 'saved once, and the sender has one new thank-you, not read yet';
    },
    async cancel(step, note) {
      const of = giftOf(step);
      const { project: read } = await project(step.person, of.id);
      await ok('cancelling', step.person, 'POST', '/api/qr/projects/' + of.id + '/claim-passes/' + read.recipients[0].claimPassId + '/revoke');
      const { gifts: list } = await ok("reading the sender's record", step.person, 'GET', '/api/bound-gifts/sent/' + of.id);
      must(list[0].status === 'ENDED' && !list[0].payout, 'the gift is not shown as ended and unpaid');
      note.observed = 'ended before it was collected';
    },
    refund: (step, note) => refund(step.person, giftOf(step).id, note),
    async cancelled_seen(step, note) {
      const seen = await readBound(step, step.person);
      must(seen.status === 'ENDED' && seen.canCollect === false, 'the cancelled gift can still be collected');
      note.observed = 'it says that it has ended, and offers nothing to collect';
    },
    async pass_expiry(step, note) {
      const before = await readBound(step);
      await world.moveClock(Date.parse(before.expiresAt) + 60_000);
      const after = await readBound(step);
      must(after.status === 'REDEEMED' && after.payout.status === 'confirmed', 'the collected gift changed when its expiry passed');
      note.observed = 'its expiry has passed; it is still collected and paid';
    },
  };

  async function refund(person, id, note) {
    const { funding } = await ok('reading the funding', person, 'GET', '/api/qr/projects/' + id + '/funding');
    const free = (BigInt(funding.availableAtomic) + BigInt(funding.excessAtomic)).toString();
    const asked = await ok('taking the money back', person, 'POST', '/api/qr/projects/' + id + '/refund', { body: { expectedRefundAtomic: free } });
    const list = await until('the refund to be confirmed', () => ok('reading the payments', person, 'GET', '/api/outbox/projects/' + id + '/payouts'), ({ payouts }) => ['confirmed', 'failed'].includes(payouts.find((one) => one.id === asked.payout.id)?.status));
    const paid = list.payouts.find((one) => one.id === asked.payout.id);
    must(paid.status === 'confirmed' && paid.destination === people[person].keys.publicKey(), "the refund is not confirmed to the owner's wallet");
    note.observed = "confirmed, to the owner's own wallet";
  }
  /** Everything in the bell: thank-yous, unlocked designs and whatever else rings it. */
  const bellOf = async (person) => (await ok('reading the bell', person, 'GET', '/api/notifications?limit=50')).data;
  const thanksOf = async (person, limit = 50) => (await ok('reading the thank-yous', person, 'GET', '/api/notifications?type=thank_you&limit=' + limit)).data;

  // ---------------------------------------------------------------- drafts, contacts, points
  const studioHands = {
    async draft_create(step) {
      drafts.set(step.person, { id: await created(step.person, step.person + "'s draft " + run, GIFT_XLM * 2) });
    },
    async draft_save(step, note) {
      const { person } = step;
      const draft = drafts.get(person);
      // Maya's draft is the one that becomes two gifts; the others name two people each and are never sent.
      const [one, two] = person === 'Maya' ? ['Noor', 'Ari'] : ['Maya', 'Jules', 'Noor', 'Ari'].filter((name) => name !== person);
      draft.saved = [one, two].map((name) => ({ name, email: people[name].email, amount: String(GIFT_XLM) }));
      if (person === 'Sam') draft.saved = world.recipientsFile; // from a file, as organizers do
      await ok('saving the recipients', person, 'POST', '/api/recipients/bulk', { body: { projectId: draft.id, recipients: draft.saved } });
      if (person === 'Noor') {
        const { skins } = await ok('reading the points', person, 'GET', '/api/aura');
        const unlocked = skins.find(({ id }) => id === 'holoBlue').unlocked;
        const answer = await prepareFunding(person, draft, { ...words(person), ...(unlocked ? { presentation: HOLO_BLUE } : {}) });
        draft.skin = answer.presentation.skin;
        note.observed = 'saved, with the ' + (unlocked ? 'unlocked Holo Blue' : 'free') + ' design';
      }
    },
    async draft_close(step, note) {
      const { projects } = await ok('going back to the list', step.person, 'GET', '/api/qr/projects');
      must(projects.some(({ id, status }) => id === drafts.get(step.person).id && status === 'DRAFT'), 'the draft is not in the list of projects');
      note.observed = 'the list shows it as a draft';
    },
    async draft_reopen(step, note) {
      const draft = drafts.get(step.person);
      const { project: read, funding } = await project(step.person, draft.id);
      const names = (list) => list.map(({ name, email, amount }) => [name, email, Number(amount)].join()).sort();
      must(JSON.stringify(names(read.recipients)) === JSON.stringify(names(draft.saved)), 'the recipients are not the ones that were saved');
      must(read.status === 'DRAFT' && read.recipients.every(({ claimPassId }) => claimPassId === null) && (!funding || funding.fundedAtomic === '0'), 'something was sent or paid from the draft');
      if (draft.skin) must(read.qrEvent.metadata.presentation.skin === draft.skin, 'the design is not the one that was saved');
      if (step.person === 'Maya') {
        gifts.set('P13', { id: draft.id, key: randomUUID(), to: draft.saved, design: words('Maya') });
        record.keepOut(gifts.get('P13').design.note);
        record.project('P13', draft.id);
      }
      note.observed = draft.saved.length + ' recipients as they were saved, nothing sent or paid';
    },
    async contacts(step, note) {
      const csv = ['displayName,email,wallet,tags', ...['Maya', 'Lee', 'Ari'].map((name) => [name, people[name].email, people[name].keys.publicKey(), 'volunteers'].join())].join('\n');
      const first = await ok('importing the contacts', step.person, 'POST', '/api/contacts/import', { body: { csv } });
      must(first.created === 3 && first.invalid === 0, 'the three contacts of the file were not stored');
      note.observed = 'three contacts stored from the file';
    },
    async aura_locked(step, note) {
      const { auraPoints, skins } = await ok('reading the points', step.person, 'GET', '/api/aura');
      must(auraPoints === 0 && !skins.find(({ id }) => id === 'holoBlue').unlocked, 'she has points, or Holo Blue is open, before her first gift');
      note.observed = 'no points, and Holo Blue is locked';
    },
    async aura_unlocked(step, note) {
      const read = () => ok('reading the points', step.person, 'GET', '/api/aura');
      const { auraPoints, skins } = await until('the points of the confirmed gift', read, (aura) => aura.auraPoints > 0, 30_000);
      must(auraPoints === 10 && skins.find(({ id }) => id === 'holoBlue').unlocked, 'one confirmed gift did not give ten points and Holo Blue');
      note.observed = 'ten points, and Holo Blue is unlocked';
    },
    async all_thanks(step, note) {
      // The list of thank-yous, not the bell: that holds unlocked designs as well.
      const [page, all] = [await thanksOf(step.person, 5), await thanksOf(step.person)];
      must(page.recentNotifications.length === 5 && all.recentNotifications.length === 6, 'the first page of the list does not hold five of six thank-yous');
      const first = all.recentNotifications.at(-1);
      must(!page.recentNotifications.some(({ id }) => id === first.id), 'the first thank-you is still on the first page');
      const opened = await ok('opening the first thank-you', step.person, 'POST', '/api/thanks/notifications/' + first.id + '/open');
      must(opened.gift.projectId === giftOf(step).id && opened.read === true, "the first thank-you is not the one for Maya's gift");
      note.observed = 'six thank-yous in the list, five on its first page; the first one opens and is read';
    },
  };

  // ---------------------------------------------------------------- Sam's two campaigns
  async function setUpEvent(person, event, { id, redemptionDays }) {
    const at = world.rigNow().getTime();
    event.endAt = new Date(at + HOUR);
    const answer = await ok('creating the event', person, 'POST', '/api/qr/events', {
      body: { projectId: id, startAt: new Date(at - 60_000).toISOString(), endAt: event.endAt.toISOString(), eventType: 'POOL', poolSize: EVENT_GUESTS, amount: String(GIFT_XLM), graceMinutes: 0, redemptionDays, redemptionMode: 'AFTER_EVENT' },
      turns: 1,
    });
    event.eventId = answer.event.id;
    event.codes = (await ok('making the tickets', person, 'POST', '/api/qr/events/' + event.eventId + '/codes', { body: { count: EVENT_GUESTS } })).codes;
    must(event.codes.length === EVENT_GUESTS && new Set(event.codes).size === EVENT_GUESTS, 'there are not three different tickets');
    record.keepOut(...event.codes);
    event.due = (await ok('reading the funding', person, 'GET', '/api/qr/projects/' + id + '/funding')).funding.shortfallAtomic;
  }
  const eventHands = {
    async event_create(step, note) {
      const event = { id: await created(step.person, 'Volunteer Night A ' + run, GIFT_XLM * EVENT_GUESTS), key: randomUUID() };
      events.set(step.event, event);
      record.project('P15', event.id);
      await setUpEvent(step.person, event, { id: event.id, redemptionDays: 5 });
      note.observed = 'three tickets, nothing funded yet';
    },
    event_convert: (step, note) => convert(step.person, events.get(step.event), note),
    event_fund: (step, note) => fund(step.person, events.get(step.event), note),
    async event_open(step, note) {
      const { project: read } = await ok('opening the event', step.person, 'POST', '/api/qr/projects/' + events.get(step.event).id + '/activate');
      must(read.status === 'ACTIVE', 'the event is not open');
      note.observed = 'open';
    },
    async event_claim(step, note) {
      const [code] = events.get(step.event).codes;
      const wallet = people[step.person].keys.publicKey();
      const ticket = await ok('opening the ticket', null, 'GET', '/api/qr/' + code);
      must(ticket.active === true, 'the ticket cannot be used');
      await ok('claiming', null, 'POST', '/api/qr/claim', { body: { code, wallet, receiveAsset: 'XLM' } });
      const seen = await until('the payment to be confirmed', () => ok('opening the ticket', null, 'GET', '/api/qr/' + code), ({ payout }) => ['confirmed', 'failed'].includes(payout?.status));
      must(seen.payout.status === 'confirmed', 'the payment failed');
      note.observed = "confirmed on the guest's own ticket page";
    },
    async event_save_spot(step, note) {
      const event = events.get(step.event);
      const since = new Date();
      const answer = await ok('saving the spot', null, 'POST', '/api/qr/passes/issue', { body: { projectId: event.id, email: people[step.person].email, code: event.codes[1] } });
      event.spot = { token: await passFromMail(step.person, since), expiresAt: Date.parse(answer.expiresAt) };
      note.observed = 'one place is held, and the link is in the mail';
    },
    async event_close(step, note) {
      const { project: read } = await ok('closing the event', step.person, 'POST', '/api/qr/projects/' + events.get(step.event).id + '/end');
      must(read.status === 'ENDED', 'the event is not closed');
      note.observed = 'closed';
    },
    event_refund: (step, note) => refund(step.person, events.get(step.event).id, note),
    async event_over(step, note) {
      await world.moveClock(events.get(step.event).endAt.getTime() + 60_000);
      note.observed = 'the end of the event has passed';
    },
    async event_collect_spot(step, note) {
      const { spot } = events.get(step.event);
      const seen = await readPass(spot.token, null);
      must(seen.canRedeem === true, 'the saved spot cannot be collected after the event');
      await collectPass(step.person, spot, note);
    },
    async event_run_again(step, note) {
      const before = events.get('EA');
      const { project: draft } = await ok('running it again', step.person, 'POST', '/api/qr/projects/' + before.id + '/run-again', { body: { name: 'Volunteer Night B ' + run }, headers: { 'Idempotency-Key': randomUUID() } }); // it has a limit of its own, ten a minute
      events.set(step.event, { id: draft.id, key: randomUUID() });
      record.project('P16', draft.id);
      const { project: read, funding } = await project(step.person, draft.id);
      must(read.status === 'DRAFT' && read.id !== before.id, 'it is not a fresh draft');
      must(!read.qrEvent && !funding && read.recipients.length === 0, 'the draft already has an event, money or recipients');
      const text = JSON.stringify(read);
      const old = [before.id, before.eventId, ...before.codes, before.spot.token, people.Maya.keys.publicKey(), people.Maya.email, people.Lee.email, before.endAt.toISOString()];
      must(!old.some((one) => text.includes(one)), 'the draft carries something of the first campaign');
      note.observed = 'a draft of its own, with nothing of the first campaign in it';
    },
    async event_set_up(step, note) {
      const event = events.get(step.event);
      const earlier = events.get('EA').codes;
      await setUpEvent(step.person, event, { id: event.id, redemptionDays: 1 });
      must(!event.codes.some((code) => earlier.includes(code)), 'a ticket of the first campaign came back');
      note.observed = 'its own dates and three new tickets';
    },
    async event_spot_expires(step, note) {
      const { spot } = events.get(step.event);
      await world.moveClock(spot.expiresAt + 60_000);
      const seen = await readPass(spot.token, null);
      must(seen.status === 'EXPIRED' && seen.canRedeem === false && !seen.payout, 'the saved spot did not expire unpaid');
      note.observed = 'expired, and nothing was paid for it';
    },
  };

  // ---------------------------------------------------------------- before the first act, and the day after
  async function belongings(person) {
    const { projects } = await ok('reading the projects', person, 'GET', '/api/qr/projects');
    const thanks = await thanksOf(person);
    const { auraPoints, skins } = await ok('reading the points', person, 'GET', '/api/aura');
    const money = {};
    for (const { id } of projects) {
      const { project: read, funding } = await project(person, id);
      const { fundedAtomic, paidAtomic, reservedAtomic, availableAtomic, excessAtomic, refundedAtomic } = funding ?? {};
      money[id] = { status: read.status, recipients: read.recipients.map(({ status, claimPassId }) => [status, claimPassId]), funding: funding && { fundedAtomic, paidAtomic, reservedAtomic, availableAtomic, excessAtomic, refundedAtomic } };
    }
    return JSON.stringify({ money, thanks: thanks.recentNotifications.map(({ id, read }) => [id, read]), unread: thanks.totalUnread, auraPoints, open: skins.filter(({ unlocked }) => unlocked).map(({ id }) => id) });
  }
  /** What the wallet is asked to sign at a sign-in. It moves nothing. */
  async function signedChallenge(person) {
    const { keys } = people[person];
    const challenge = await ok('asking for a sign-in', null, 'POST', '/auth/sep10/challenge', { body: { account: keys.publicKey() } });
    const tx = TransactionBuilder.fromXDR(challenge.xdr, network);
    tx.sign(keys);
    return tx.toXDR();
  }
  /** Signs in, and answers with what the server knows of the wallet. */
  async function signIn(person, signedXDR) {
    const answer = await ok('signing in', null, 'POST', '/auth/sep10/verify', { body: { signedXDR } });
    people[person].session = answer.token;
    return answer.accountStatus;
  }
  let unchecked = null; // the person at the door whose wallet was not checked
  const otherHands = {
    async busy_evening(step, note) {
      const before = await world.payoutsMade();
      if (before < 250) await world.busyEvening();
      const now = await world.payoutsMade();
      must(now >= 250, 'only ' + now + ' gifts were paid on this copy before the run');
      note.observed = now + ' earlier payments' + (before < 250 ? ', made now' : ', from earlier runs');
    },
    async sign_in(step, note) {
      const signed = await signedChallenge(step.person);
      const status = await pace.accountLook(() => signIn(step.person, signed));
      const onLedger = step.person !== 'Noor';
      must(status === (onLedger ? 'active' : 'pending activation'), 'the server says that the wallet is "' + status + '"');
      note.observed = onLedger ? 'signed in; the wallet is on the ledger' : 'signed in with a wallet that is not on the ledger yet';
    },
    /** The server remembers a wallet that it has checked, so this can only happen to two people who sign in for the first time. */
    async two_at_the_door(step, note) {
      const two = step.people;
      const signed = await Promise.all(two.map(signedChallenge));
      const statuses = await pace.accountLook(() => Promise.all(two.map((person, i) => signIn(person, signed[i]))));
      const again = two.filter((_, i) => statuses[i] === 'not checked');
      must(again.length === 1 && statuses.includes('active'), 'two sign-ins in the same second were answered "' + statuses.join('" and "') + '", and one was expected to be left unchecked');
      [unchecked] = again;
      note.pressed = Object.fromEntries(two.map((person) => [person, 1]));
      note.observed = 'both were signed in; the wallet of ' + unchecked + ' was not checked';
    },
    async sign_in_again(step, note) {
      note.person = unchecked;
      const signed = await signedChallenge(unchecked);
      const status = await pace.accountLook(() => signIn(unchecked, signed));
      must(status === 'active', 'the second sign-in of the person who was not checked says "' + status + '"');
      note.observed = 'signed in once more, and the wallet was checked';
    },
    async verify_name(step, note) {
      const { username } = people[step.person];
      record.keepOut(username);
      const mine = await pace.accountLook(() => ok('taking the username', step.person, 'POST', '/api/names/me', { body: { name: username } }));
      must(mine.wallet === people[step.person].keys.publicKey(), 'the username belongs to another wallet');
      const { profile } = await ok('making it findable', step.person, 'PUT', '/api/names/visibility', { body: { discoverable: true } });
      must(profile.discoverable === true, 'the username cannot be found');
      note.observed = 'the username is theirs and can be found';
    },
    async starting_point(step, note) {
      for (const person of Object.keys(people)) {
        const { projects } = await ok('reading the projects', person, 'GET', '/api/qr/projects');
        const { recentNotifications, totalUnread } = await bellOf(person);
        const { auraPoints } = await ok('reading the points', person, 'GET', '/api/aura');
        must(projects.length === 0 && recentNotifications.length === 0 && totalUnread === 0 && auraPoints === 0, person + ' does not start with nothing');
        must(StrKey.isValidEd25519PublicKey(people[person].keys.publicKey()), person + ' has no wallet');
      }
      note.observed = 'six people with no projects, no alerts and no points';
    },
    async topup(step, note) {
      const noor = people.Noor.keys.publicKey();
      const before = await ledger.balance(noor);
      must(before !== null, "Noor's wallet was not opened by her gift");
      await ledger.pay(helper.keys, noor, '20');
      must((await ledger.balance(noor)) > before, 'the top-up did not arrive');
      note.observed = "her wallet was opened by the gift; the helper's payment arrived";
    },
    async next_day(step, note) {
      theirs = {};
      for (const person of Object.keys(people)) theirs[person] = await belongings(person);
      await world.moveClock(world.rigNow().getTime() + 26 * HOUR);
      note.observed = "the rig's clock is 26 hours later";
    },
    async reopen(step, note) {
      must((await belongings(step.person)) === theirs[step.person], 'something changed overnight although nobody acted');
      note.observed = 'everything as it was the day before';
    },
    async fresh_browser(step, note) {
      const bound = [...gifts.values()].filter(({ locator }) => locator).map(({ locator }) => locator);
      const mailed = [...gifts.values()].flatMap(({ collected }) => Object.values(collected ?? {}).map(({ token }) => token));
      await nobodyCan(bound, mailed);
      note.observed = bound.length + ' links to a wallet and ' + mailed.length + ' emailed links: nothing to collect, no reply, no name';
    },
  };
  /** Somebody who holds nothing but the links: each is opened and tried without a session, and nothing may come of it. */
  async function nobodyCan(bound, mailed) {
    const booked = await world.payoutsBooked();
    for (const locator of bound) {
      const seen = await ok('opening a link signed out', null, 'GET', '/api/bound-gifts/' + locator);
      must(seen.access === 'sign_in' && Object.keys(seen).length === 2, 'a link alone shows more than that a gift is waiting');
      for (const act of ['collect', 'reply']) {
        const answer = await ask(null, 'POST', '/api/bound-gifts/' + locator + '/' + act, { body: act === 'reply' ? { text: 'Not mine' } : {} });
        must(answer.status === 401, 'a link alone was answered ' + answer.status + ' when it tried to ' + act);
      }
    }
    for (const token of mailed) {
      const seen = await readPass(token, null);
      must(seen.status === 'REDEEMED', 'an emailed gift is not shown as collected');
      const again = await ask(null, 'POST', '/api/qr/passes/' + token + '/redeem', { body: { wallet: helper.keys.publicKey(), receiveAsset: 'XLM' } });
      must(again.status === 400 && again.body.error === 'already_redeemed', 'collecting an emailed gift a second time was answered ' + again.status + ' ' + (again.body.error ?? '') + ', and not that it was used');
      const reply = await ask(null, 'POST', '/api/thanks/gifts/' + encodeURIComponent(seen.payout.id), { body: { text: 'Not mine' } });
      must(reply.status === 401, 'a thank-you without the key of the first collection was answered ' + reply.status);
    }
    const more = (await world.payoutsBooked()) - booked;
    must(more === 0, more + ' more payout' + (more === 1 ? ' was' : 's were') + ' booked after everything was tried again');
  }

  /** A read as this person, for the six browsers. */
  const read = (person, path) => ok('reading', person, 'GET', path);
  return { ...giftHands, ...studioHands, ...eventHands, ...otherHands, read, nobodyCan };
}
