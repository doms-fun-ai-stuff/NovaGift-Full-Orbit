/**
 * "Run it again": what a new draft may take from a project that ran before.
 *
 * The rule is a short list of what is carried, and everything else is left
 * behind by construction: carriedFrom sees only the fields of RunAgainSource,
 * and the route asks the database for those fields and no others.
 *
 * Carried: the kind of project and its asset (columns of the draft), and the
 * draft's start, which is stored with it in Project.startsFrom: the look the
 * host chose (the stored presentation) and two suggestions the host reviews
 * before anything is funded, how many gifts and how much each. A Standard
 * project also gives the message and the signature it sent, but only when
 * they can be reused: the project has at least two recipients, and the words
 * name none of them (any word of a recipient's name, of any length, compared
 * without accents or case) and are plain words: no digit, no address, no
 * link, no payment reference. A gift written to one person keeps its words.
 * When words were left behind the start says why, so the host can be told.
 *
 * The recipients are read for exactly two things: how many gifts of what
 * amount, and whether the stored words name one of them. Nothing of a
 * recipient reaches the answer.
 *
 * startsFromSchema is the one shape the stored start may have. It is strict:
 * six keys, each with a value of its own kind, and no free text that holds a
 * private detail. The route passes the start through it before storing it.
 */
import { z } from 'zod';
import { storedPresentationSchema } from '../shared/presentation.js';
import { GIFT_NOTE_MAX, SENDER_NAME_MAX, giftWords, storedPresentation } from './gift-design.js';
import { fromAtomic } from './ids.js';

/** The only fields of a project that Run it again reads. */
export type RunAgainSource = {
  kind: 'STANDARD' | 'QR_EVENT';
  assetCode: string;
  /** The ledger row: a QR event, or a Standard project's DIRECT row (its amount is then the whole total). */
  event: { eventType: string; poolSize: number; amountAtomic: bigint; metadata: unknown } | null;
  recipients: Array<{ name: string; email: string | null; wallet: string | null; amount: string | { toFixed(): string } }>;
};

type Person = RunAgainSource['recipients'][number];
/** What is needed of a person to see whether a text names them. */
type Named = Pick<Person, 'name' | 'email' | 'wallet'>;

const EXACT = /^\d+(\.\d{1,7})?$/;
const WORDS = /[\p{L}\p{N}]+/gu;

/**
 * What a reusable message or signature may not hold, whoever it belongs to. The rule is what is allowed, plain
 * words, and not a list of things to catch: a list always misses a form. So no digit at all (which closes every
 * date and time in digits, phone numbers, street numbers and postcodes, and codes that hold one), none of "@",
 * "/" and "*" (addresses and links), no dotted token such as "example.com", no payment reference and no long
 * unbroken run of letters (a key or a code). When in doubt the words stay behind: the host can type them again,
 * and a private word sent to strangers cannot be taken back.
 */
const NOT_PLAIN_WORDS = [
  /\p{N}/u, // any digit
  /[@/*]/, // an email, a link, a federation address
  /\p{L}\.\p{L}{2,}/u, // a dotted token: a domain, a link without its scheme
  /\bNG\s*-\s*[A-Z0-9]{6,}\b/i, // a payment reference (a deposit memo), spaced or not
  /\p{L}{30,}/u, // no word is this long: an account address or a code written in letters
];

/** True when the text holds anything but plain words: a digit, an address, a link or a payment reference. */
export const holdsPrivateDetail = (text: string): boolean => NOT_PLAIN_WORDS.some((detail) => detail.test(text));

const reusableText = (max: number) =>
  z.string().min(1).max(max).refine((text) => !holdsPrivateDetail(text), 'A reusable message cannot hold a digit, an address, a link or a payment reference').nullable();

/** Why a stored message or signature was not carried. */
const LEFT_BEHIND = ['not_to_several', 'names_recipient', 'private_detail'] as const;

/**
 * The one shape of Project.startsFrom. Strict: any other key is refused, and so is a value that is not what its key
 * says. The amount and the count are suggestions; nothing that moves money reads any of it.
 */
export const startsFromSchema = z.strictObject({
  presentation: storedPresentationSchema.nullable(),
  note: reusableText(GIFT_NOTE_MAX),
  senderName: reusableText(SENDER_NAME_MAX),
  /** Decimal XLM for one gift, when every gift of the earlier project had the same amount. */
  suggestedAmount: z.string().regex(EXACT).nullable(),
  suggestedCount: z.number().int().positive().nullable(),
  wordsLeftBehind: z.enum(LEFT_BEHIND).nullable(),
});
export type StartsFrom = z.infer<typeof startsFromSchema>;

/** What the new draft is made of: three columns of its own, and its start (null when there is nothing to start from). */
export type Carried = {
  kind: 'STANDARD' | 'QR_EVENT';
  assetCode: string;
  /** Decimal XLM: what the suggested gifts add up to, "0" when there is nothing to suggest. */
  budget: string;
  startsFrom: StartsFrom | null;
};

/** An amount in stroops, or null when it is not exact to 7 decimals. */
function stroops(amount: Person['amount']): bigint | null {
  const text = typeof amount === 'string' ? amount : amount.toFixed();
  if (!EXACT.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, '0'));
}

/**
 * The words of a text, without accents, without invisible characters (a zero-width space, a soft hyphen) and in
 * lower case, so "Jose" and "José" (in either Unicode form) are one word and a name cannot be split out of sight.
 */
const wordsOf = (text: string) => text.normalize('NFKD').replace(/[\p{M}\p{Cf}]+/gu, '').toLowerCase().match(WORDS) ?? [];

/** The name part of an address: what stands before "@" and before any "+". Never its domain. */
const mailbox = (address: string | null) => (address ?? '').split('@')[0].split('+')[0];

/** The words a person can be named by: their name (or its name part, when an address was stored as the name) and the name part of their address. */
function namesOf(person: Named): string[] {
  const name = person.name.includes('@') ? mailbox(person.name) : person.name;
  return [...wordsOf(name), ...wordsOf(mailbox(person.email))];
}

/** True when the text holds a recipient's address, or one of their names as a whole word (a word inside an address or a link is not a name). */
function namesSomeone(text: string, people: Named[]): boolean {
  const lower = text.toLowerCase();
  const said = new Set(wordsOf(text.replace(/\S+@\S+|\S*(?:https?:\/\/|www\.)\S*/gi, ' ')));
  return people.some((person) => {
    const exact = [person.email, person.wallet, person.name.includes('@') ? person.name : null];
    if (exact.some((value) => value && value.trim() && lower.includes(value.trim().toLowerCase()))) return true;
    return namesOf(person).some((name) => said.has(name));
  });
}

/**
 * Why a message or signature cannot be reused for these people, or null when it can. One rule for words carried
 * from an earlier project and for words the host types on the draft: it names nobody on the list, and it is plain
 * words.
 */
export function whyNotReusable(text: string, people: Named[]): 'names_recipient' | 'private_detail' | null {
  return namesSomeone(text, people) ? 'names_recipient' : holdsPrivateDetail(text) ? 'private_detail' : null;
}

type Words = Pick<StartsFrom, 'note' | 'senderName' | 'wordsLeftBehind'>;

/** The message and signature, when the project sent them to several people and they can be reused; else why not. */
function reusableWords(source: RunAgainSource): Words {
  const none: Words = { note: null, senderName: null, wordsLeftBehind: null };
  if (source.event?.eventType !== 'DIRECT') return none;
  const stored = giftWords(source.event.metadata);
  if (!stored.note && !stored.senderName) return none;
  if (source.recipients.length < 2) return { ...none, wordsLeftBehind: 'not_to_several' };
  const reasons: Array<Words['wordsLeftBehind']> = [];
  const kept = (text: string | null) => {
    if (!text) return null;
    const reason = whyNotReusable(text, source.recipients);
    if (reason) reasons.push(reason);
    return reason ? null : text;
  };
  return { note: kept(stored.note), senderName: kept(stored.senderName), wordsLeftBehind: reasons[0] ?? null };
}

/** How many gifts and of what amount, with what they add up to. */
function suggestions(source: RunAgainSource): Pick<StartsFrom, 'suggestedAmount' | 'suggestedCount'> & { budget: string } {
  if (source.event && source.event.eventType !== 'DIRECT') {
    const each = BigInt(source.event.amountAtomic);
    return { suggestedAmount: fromAtomic(each), suggestedCount: source.event.poolSize, budget: fromAtomic(each * BigInt(source.event.poolSize)) };
  }
  if (source.recipients.length === 0) return { suggestedAmount: null, suggestedCount: null, budget: '0' };
  const amounts = source.recipients.map((person) => stroops(person.amount));
  const exact = amounts.filter((amount): amount is bigint => amount !== null);
  if (exact.length !== amounts.length) return { suggestedAmount: null, suggestedCount: amounts.length, budget: '0' };
  const same = exact.every((amount) => amount === exact[0]);
  return {
    suggestedAmount: same ? fromAtomic(exact[0]) : null,
    suggestedCount: exact.length,
    budget: fromAtomic(exact.reduce((sum, amount) => sum + amount, 0n)),
  };
}

/**
 * The look of the earlier gifts. A ribbon initial is a personal touch: on a gift made for one person it is theirs
 * and stays behind with their message; given to several people it was the host's choice for everyone.
 */
function reusableLook(source: RunAgainSource): StartsFrom['presentation'] {
  const look = storedPresentation(source.event?.metadata);
  if (!look?.initial || source.event?.eventType !== 'DIRECT' || source.recipients.length > 1) return look;
  const design = { ...look };
  delete design.initial;
  return design;
}

export function carriedFrom(source: RunAgainSource): Carried {
  const { budget, ...suggested } = suggestions(source);
  const start: StartsFrom = { presentation: reusableLook(source), ...reusableWords(source), ...suggested };
  const empty = Object.values(start).every((value) => value === null);
  return { kind: source.kind, assetCode: source.assetCode, budget, startsFrom: empty ? null : start };
}
