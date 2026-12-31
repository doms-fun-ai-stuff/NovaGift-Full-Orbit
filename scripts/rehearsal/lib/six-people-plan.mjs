// The six-person run as a list of steps, in the order they are done (scripts/rehearsal/six-people.mjs). One step is one
// act of one person. Its keys are the names the observer looks for in the record, each exactly once; an act that is not
// on the observer's list is an extra. How a step is done is not said here: by requests (six-people-requests.mjs) or by
// people in browsers. No figure of money is worked out here either: the expected tables belong to the observer.

export const PEOPLE = ['Maya', 'Jules', 'Noor', 'Ari', 'Sam', 'Lee'];
/** The marks of the run. The points of the plan's stage 5 are read inside stages 1 and 3 and have no mark of their own. */
export const STAGES = ['0', '1', '2', '3', '4A', '4B', '6'];
/** What one stage can be run alone, and the stages that then run. */
const ALONE = { 1: ['1'], 3: ['3'], 4: ['4A', '4B'] };
const NOT_ALONE = {
  2: "Stage 2 needs stage 1: Jules' first thank-you is the one Maya wrote there. Run the whole, or stage 1, 3 or 4 alone.",
  6: 'Stage 6 needs every stage before it: it looks at what they left behind. Run the whole, or stage 1, 3 or 4 alone.',
};

/** @typedef {{ id: string, project: string, kind: 'bound' | 'email', from: string, to: string, minutes?: number }} Gift */
/** @type {Gift[]} */
export const GIFTS = [
  { id: 'G01', project: 'P01', kind: 'bound', from: 'Jules', to: 'Maya' },
  { id: 'G02', project: 'P02', kind: 'bound', from: 'Maya', to: 'Noor' },
  { id: 'G03', project: 'P03', kind: 'bound', from: 'Noor', to: 'Ari' },
  { id: 'G04', project: 'P04', kind: 'email', from: 'Ari', to: 'Sam' },
  { id: 'G05', project: 'P05', kind: 'bound', from: 'Sam', to: 'Lee', minutes: 60 }, // the one gift whose expiry is passed
  { id: 'G06', project: 'P06', kind: 'bound', from: 'Lee', to: 'Jules' },
  { id: 'G07', project: 'P07', kind: 'bound', from: 'Lee', to: 'Jules' },
  { id: 'G08', project: 'P08', kind: 'bound', from: 'Jules', to: 'Maya' },
  { id: 'G09', project: 'P09', kind: 'bound', from: 'Jules', to: 'Noor' },
  { id: 'G10', project: 'P10', kind: 'bound', from: 'Jules', to: 'Ari' },
  { id: 'G11', project: 'P11', kind: 'bound', from: 'Jules', to: 'Sam' },
  { id: 'G12', project: 'P12', kind: 'bound', from: 'Jules', to: 'Lee' },
];

const EXPECTED = {
  create: 'the gift is made for this one person, and nothing is paid yet',
  decline: 'the approval is declined; nothing leaves the wallet and the gift can still be paid',
  fund: 'one press, one approval, one payment, and the project is funded',
  send: 'the gift is sent once and its link or email exists',
  open: 'the recipient sees the gift and it is not collected by looking',
  leave: 'the recipient goes away; nothing is collected',
  open_again: 'the same gift is still there, uncollected',
  collect: "one payment to the recipient's own wallet, confirmed on the ledger",
  reply: 'one thank-you is saved for the sender',
  cancel: 'the gift ends before it is collected; its money stays with the project',
  refund: "the money that is free goes back to the owner's wallet, confirmed on the ledger",
  pass_expiry: "the rig's clock passes this one gift's expiry; the collected gift stays collected",
};
const step = (stage, person, does, keys, expected, more = {}) => ({ keys: [keys].flat(), stage, person, does, expected, ...more });
const extra = (stage, person, does, expected, more = {}) => step(stage, person, does, 'extra:' + (more.name ?? does), expected, more);

/**
 * On the front page one press makes the gift, asks the wallet, pays and sends. In browsers those three acts are one step
 * with three keys. Noor's gift stays apart: she makes it in Studio, where she can decline and pay later.
 */
function asPressed(steps) {
  const parts = ['create', 'fund', 'send'];
  return steps.flatMap((one) => {
    if (!parts.includes(one.does) || one.gift.kind === 'standard' || one.gift.id === 'G03') return [one];
    if (one.does !== 'create') return [];
    return [step(one.stage, one.person, 'send_gift', parts.map((does) => one.gift.id + '.' + does), 'one press makes the gift for this one person, asks the wallet once, pays once and sends it once', { gift: one.gift })];
  });
}

/** The acts of one gift to one person, with who does each. */
function giftSteps(stage, gift, actions) {
  const recipients = new Set(['open', 'leave', 'open_again', 'collect', 'reply', 'pass_expiry']);
  return actions.split(' ').map((does) => step(stage, recipients.has(does) ? gift.to : gift.from, does, gift.id + '.' + does, EXPECTED[does], { gift }));
}
const [g1, g2, g3, g4, g5, g6, g7, ...five] = GIFTS;
const WHOLE = 'create fund send collect reply';

const setUp = [
  extra('0', 'helper', 'busy_evening', "at least 250 gifts were paid from NovaGift's account on this copy before the first act"),
  ...PEOPLE.slice(0, 4).map((person) => extra('0', person, 'sign_in', person === 'Noor' ? 'she signs in although her wallet is not on the ledger yet' : 'the person signs in with their own wallet', { name: 'sign_in:' + person })),
  step('0', 'Lee', 'two_at_the_door', ['extra:sign_in:Sam', 'extra:sign_in:Lee'], 'Sam and Lee sign in within the same second: both are signed in, and the server checks one of the two wallets on the ledger', { people: ['Sam', 'Lee'] }),
  extra('0', 'Lee', 'sign_in_again', 'the one of the two whose wallet was not checked, Sam or Lee, simply signs in again'),
  ...['Maya', 'Jules'].map((person) => extra('0', person, 'verify_name', 'the username belongs to this wallet and can be found', { name: 'verified_name:' + person })),
  extra('0', 'helper', 'starting_point', 'no projects, no alerts, no points; the starting balances are read'),
];

const rotation = [
  ...giftSteps('1', g1, 'create fund send open leave open_again collect reply'),
  ...giftSteps('1', g2, WHOLE),
  extra('1', 'helper', 'topup', "the helper's own wallet pays Noor directly, so that she can send; NovaGift is not involved"),
  extra('1', 'Noor', 'aura_locked', 'no points yet, and Holo Blue is locked', { name: 'aura_before' }),
  ...giftSteps('1', g3, 'create decline fund send collect'),
  extra('1', 'Noor', 'aura_unlocked', 'ten points for the one confirmed gift, and Holo Blue is unlocked', { name: 'aura_after' }),
  ...giftSteps('1', g4, WHOLE),
  ...giftSteps('1', g5, 'create fund send collect'),
  ...giftSteps('1', g6, 'create fund send cancel refund'),
  extra('1', 'Jules', 'cancelled_seen', 'the cancelled gift says that it has ended and offers nothing to collect', { gift: g6 }),
  ...giftSteps('1', g7, WHOLE),
  // Last, because the clock moves for everyone: every other gift of the stage is collected or cancelled by now.
  ...giftSteps('1', g5, 'pass_expiry reply'),
];

const roundTrips = [
  ...five.flatMap((gift) => giftSteps('2', gift, 'create fund send')),
  ...['collect', 'reply'].flatMap((does) => five.flatMap((gift) => giftSteps('2', gift, does))),
  extra('2', 'Jules', 'all_thanks', 'six thank-yous in the list, more than its first five, and the first one, from Maya, still opens', { gift: g1 }),
];

const DRAFT_EXPECTED = {
  create: 'a Standard draft exists; nothing is due and nothing is sent',
  save: 'its recipients are stored with it',
  close: 'the person leaves it; nothing changes',
  reopen: 'the draft is as it was saved, and nothing was sent or paid',
};
const pair = ['G13', 'G14'];
const shared = { id: 'G13', project: 'P13', kind: 'standard', from: 'Maya', to: ['Noor', 'Ari'] };
const both = (does, expected) => step('3', 'Maya', does, pair.map((id) => id + '.' + does), expected, { gift: shared });
const drafts = [
  extra('3', 'Sam', 'contacts', 'the contacts of a file are stored once'),
  ...['create', 'save', 'close', 'reopen'].flatMap((does) => PEOPLE.map((person) => step('3', person, 'draft_' + does, 'D-' + person + '.draft_' + does, DRAFT_EXPECTED[does]))),
  both('create', "Maya's draft becomes two gifts, one for Noor and one for Ari, with one total due"),
  both('fund', 'one press, one approval, one payment for the two gifts together'),
  both('send', 'two emails, one for each recipient'),
  ...[['G13', 'Noor'], ['G14', 'Ari']].map(([id, to]) => step('3', to, 'collect', id + '.collect', EXPECTED.collect, { gift: { ...shared, id, to } })),
];

const eventStep = (stage, id, person, does, action, expected, more = {}) => step(stage, person, does, id + '.' + action, expected, { event: id, ...more });
const campaignA = (paidWith) => [
  eventStep('4A', 'EA', 'Sam', 'event_create', 'create', 'an event for three guests with three tickets, not open yet'),
  ...(paidWith === 'usdc' ? [eventStep('4A', 'EA', 'Sam', 'event_convert', 'convert', 'USDC becomes exactly the XLM that is due, in one approval')] : []),
  eventStep('4A', 'EA', 'Sam', 'event_fund', 'fund', EXPECTED.fund),
  extra('4A', 'Sam', 'event_open', 'the event is open for its guests', { event: 'EA', name: 'EA.open' }),
  eventStep('4A', 'EA', 'Maya', 'event_claim', 'claim:Maya', "one payment to Maya's own wallet, confirmed on the ledger"),
  eventStep('4A', 'EA', 'Lee', 'event_save_spot', 'save_spot:Lee', 'one place is held for Lee and the link is in the mail'),
  eventStep('4A', 'EA', 'Sam', 'event_close', 'close', 'no new claims or saved spots; the saved spot stays good'),
  eventStep('4A', 'EA', 'Sam', 'event_refund', 'refund:1', "the ticket nobody used goes back to Sam's wallet; the saved spot stays held"),
  extra('4A', 'helper', 'event_over', "the rig's clock passes the end of the event, when saved spots can be collected", { event: 'EA', name: 'EA.over' }),
  eventStep('4A', 'EA', 'Lee', 'event_collect_spot', 'collect_spot:Lee', "one payment to Lee's own wallet, confirmed on the ledger"),
];
const campaignB = [
  eventStep('4B', 'EB', 'Sam', 'event_run_again', 'run_again', "a fresh draft with none of the first campaign's people, dates, codes, payments or credit"),
  extra('4B', 'Sam', 'event_set_up', 'new dates and three new tickets', { event: 'EB', name: 'EB.set_up' }),
  eventStep('4B', 'EB', 'Sam', 'event_fund', 'fund', EXPECTED.fund),
  extra('4B', 'Sam', 'event_open', 'the event is open for its guests', { event: 'EB', name: 'EB.open' }),
  eventStep('4B', 'EB', 'Maya', 'event_claim', 'claim:Maya', "one payment to Maya's own wallet, confirmed on the ledger"),
  eventStep('4B', 'EB', 'Lee', 'event_save_spot', 'save_spot:Lee', 'one place is held for Lee and the link is in the mail'),
  eventStep('4B', 'EB', 'Sam', 'event_close', 'close', 'no new claims or saved spots; the saved spot stays good'),
  eventStep('4B', 'EB', 'Sam', 'event_refund', 'refund:1', "the ticket nobody used goes back to Sam's wallet; the saved spot stays held"),
  eventStep('4B', 'EB', 'Lee', 'event_spot_expires', 'spot_expires:Lee', "the rig's clock passes the saved spot's last day and the spot ends unpaid"),
  eventStep('4B', 'EB', 'Sam', 'event_refund', 'refund:2', "the money of the expired spot goes back to Sam's wallet"),
];

const nextDay = [
  extra('6', 'helper', 'next_day', "what each person has is read, and the rig's clock moves 26 hours"),
  ...PEOPLE.map((person) => extra('6', person, 'reopen', 'projects, drafts, money, thank-yous, what was read and points are as they were the day before', { name: 'reopen:' + person })),
  extra('6', 'helper', 'fresh_browser', 'the links alone let nobody collect, reply or see who a gift is for', { name: 'fresh_browser' }),
];

/**
 * The steps of a run, in order. `campaignA`: 'xlm' or 'usdc', how Sam's first campaign is paid. `only`: one stage
 * alone ('1', '3' or '4'), after the set-up. `by`: 'request', or 'browser' for the steps as people press them.
 */
export function stepsOf({ campaignA: paidWith, only, by = 'request' }) {
  const asked = [...setUp, ...rotation, ...roundTrips, ...drafts, ...campaignA(paidWith), ...campaignB, ...nextDay];
  const whole = by === 'browser' ? asPressed(asked) : asked;
  if (only === undefined) return whole;
  if (NOT_ALONE[only]) throw new Error(NOT_ALONE[only]);
  if (!ALONE[only]) throw new Error('There is no stage ' + only + ' to run alone. Name 1, 3 or 4, or leave --only out for the whole.');
  return whole.filter(({ stage }) => stage === '0' || ALONE[only].includes(stage));
}
