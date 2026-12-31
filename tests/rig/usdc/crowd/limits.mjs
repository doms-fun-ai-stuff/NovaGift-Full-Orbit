// The limits that decide a crowd's run, with their values and where they are set. The crowd runs change none of them.
// Each is looked up in the source when a run starts: a value that is no longer there stops the run instead of
// putting a stale number into its record.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from '../../../../scripts/rig/lib/config.mjs';

const VENUE = 'server/src/middlewares/venue.ts';
const ROOM = 'server/src/middlewares/room.ts';
const CLAIM = 'server/src/routes/claimLimits.ts';
const WORKER = 'server/src/jobs/outbox.ts';

/** what, value, for whom it counts, where it is set, and how the source says it. */
const LIMITS = [
  ['the room the others are sized for', '1000 guests behind one address, each counted twice', 'address', ROOM, /export const ROOM = 1000;[\s\S]*\(own: number\): number => 2 \* ROOM \* own;/],
  ['first opening of a ticket', '3000 in 1 minute', 'address', VENUE, /const firstOpen = Router\(\)\.use\(\s*rateLimit\(\{ \.\.\.minute, limit: 3 \* ROOM \}\)/],
  ['wrong ticket codes, and a code without the proof of an opened ticket', 'as many as the general limit', 'address', VENUE, /const codeTries = rateLimit\(\{ \.\.\.minute, limit: generalLimit\(\) \}\);/],
  ['links of saved spots that lead to nothing', 'as many as the general limit', 'address', VENUE, /const missedLinks = rateLimit\(\{ \.\.\.minute, limit: generalLimit\(\), store: missed \}\);/],
  ['reading a ticket, and its payout options', '30 in 1 minute, each', 'ticket', VENUE, /const ticketLimit = 30;\s*const perTicket = \(\) => rateLimit\(\{ \.\.\.minute, limit: ticketLimit, keyGenerator: \(_req, res\) => res\.locals\.venueTicket\.ticket/],
  ['reading a ticket', '60000 in 1 minute', 'address, and event', VENUE, /const ticketReads = guestReads\(ticketLooks, roomFor\(ticketLimit\), roomFor\(ticketLimit\)\);/],
  ['payout options for a typed address, with an opened ticket or a link', '600 in 1 minute', 'address', VENUE, /const optionReads = guestReads\(perTicket\(\), 600, 800\);/],
  ['payout options for a typed address, with an opened ticket', '800 in 1 minute', 'event', VENUE, /const optionReads = guestReads\(perTicket\(\), 600, 800\);/],
  ['payout options for a typed address, without either', '30 in 1 minute', 'address', 'server/src/routes/qr.ts', /const payoutOptionsLimiter = rateLimit\(\{\s*skip: \(_req, res\) => !!res\.locals\.venueTicket,[^\n]*\s*windowMs: 60 \* 1000,[^\n]*\s*max: 30,/],
  ['the page of a saved spot', '30 looks and 10 collections in 5 minutes', 'address and link', VENUE, /const spotLooks = spotPage\(30\);\s*const spotCollections = spotPage\(10\);/],
  ['the public settings', '3000 in 1 minute', 'address', VENUE, /const settingsReads = rateLimit\(\{ \.\.\.minute, limit: 3 \* ROOM \}\);/],
  ['claims with a ticket the page has just read', '20000 in 5 minutes', 'address, and event', CLAIM, /(?:limit: roomFor\(perTicket\),\s*skip: \(_req, res\) => !res\.locals\.venueTicket[\s\S]*){2}/],
  ['claims without that', '60 in 5 minutes', 'address', CLAIM, /limit: 60,\s*skip: \(_req, res\) => !!res\.locals\.venueTicket/],
  ['claims of one ticket', '10 in 5 minutes', 'address and ticket', CLAIM, /const perTicket = 10;[\s\S]*limit: perTicket,\s*keyGenerator/],
  ['everything else (the general limit)', '1000 in 1 minute on a rig; 100 anywhere else', 'address', 'server/src/middlewares/rate.ts', /return isLocalRig \? 1000 : 100;/],
  ['the organizer\'s reads of the event', '100 in 1 minute', 'address, and wallet', VENUE, /const dashboardReads = Router\(\)\.use\(\s*rateLimit\(\{ \.\.\.minute, limit: 100 \}\)/],
  ['the payout worker takes', '20 payments at a time, one after the other', 'the whole copy', WORKER, /const BATCH_SIZE = 20;/],
  ['the payout worker looks for work', 'every 2 seconds', 'the whole copy', WORKER, /const POLL_INTERVAL = 2000;/],
];
/** How an answer names the general limit of a rig (its RateLimit-Policy header). */
export const GENERAL_LIMIT_POLICY = '1000;w=60';

export function limitsInForce(read = (file) => readFileSync(resolve(ROOT, file), 'utf8')) {
  return LIMITS.map(([what, value, countedFor, setIn, says]) => {
    if (!says.test(read(setIn))) throw new Error('the limit "' + what + ': ' + value + '" is no longer set in ' + setIn + ' as limits.mjs says; correct limits.mjs first');
    return { what, value, countedFor, setIn };
  });
}
