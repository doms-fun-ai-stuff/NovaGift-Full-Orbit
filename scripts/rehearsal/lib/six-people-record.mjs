// What the six-person run writes down, in the form its observer reads (three files in the run's own folder under .rig):
//   run-record.jsonl  one line for each key when its act has ended, whatever became of it
//   marks.jsonl       one line at the end of each stage, once no payout is on its way
//   cast.json         private: public addresses, test inboxes and project ids, nothing else
// Beside them stages.json holds the same acts for a person to read, with what was expected and what was observed. None
// of it is a verdict: whether the money is right is the observer's to say.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { StrKey } from '@stellar/stellar-sdk';

/** A step did not work. It is written down already; the run ends here and nothing is tried again. */
export class StepFailed extends Error {}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const PATTERNS = [
  [/\bhttps?:\/\/[^\s"'<>,]+/gi, '[link]'],
  [/[^\s@"'<>(]+@[^\s@"'<>)]+\.[a-z]+/gi, '[email]'],
  [/\b[GSCM][A-Z2-7]{55,68}\b/g, '[address]'],
  [/\bG[A-Z2-7]{3,}(?:…|\.{2,3})[A-Z2-7]{4,}\b/g, '[address]'],
  [/\b[0-9a-f]{32,}\b/gi, '[key]'],
  [/\b\d+(?:[.,]\d+)*\s?(?:XLM|USDC|stroops)\b/gi, '[amount]'],
];
/** A sentence without any address, link, key, email or amount, and without the words of `keepOut` (notes, ticket codes). */
export function plainWords(text, keepOut = []) {
  if (text === null || text === undefined) return null;
  let plain = String(text);
  for (const word of [...keepOut].sort((a, b) => b.length - a.length)) if (word) plain = plain.replaceAll(word, '[left out]');
  for (const [pattern, name] of PATTERNS) plain = plain.replace(pattern, name);
  return plain.replace(/\s+/g, ' ').trim();
}

/** The most requests in any stretch of `windowMs`, from readings of a counter that only grows: [{ at, total }]. */
export function rollingPeak(samples, windowMs) {
  let peak = 0;
  let from = 0;
  samples.forEach((sample, i) => {
    while (sample.at - samples[from].at > windowMs) from += 1;
    if (i > from) peak = Math.max(peak, sample.total - samples[from].total);
  });
  return peak;
}

/** Requests between two readings of the simulator's counter, for each sender and in total. */
export const countsBetween = (before, after) =>
  Object.fromEntries([...Object.keys(after.bySender).map((name) => [name, after.bySender[name].requests - (before.bySender[name]?.requests ?? 0)]), ['total', after.total.requests - before.total.requests]]);

/** The acts for which the wallet is asked. In a browser one press can make, pay and send a gift; its payment carries the question. */
const PAYS = /\.(?:fund|decline|convert)$/;
/** How often the wallet was asked, on the line of one key. When nothing of the act was to be paid, it is said on every line. */
const askedOn = (key, keys, asked) => (PAYS.test(key) || !keys.some((one) => PAYS.test(one)) ? asked : 0);

const mayBeWritten = (cast) => {
  for (const address of [...Object.values(cast.people ?? {}), ...(cast.helper ? [cast.helper] : [])].map(({ wallet }) => wallet).concat(cast.distribution ?? [])) {
    if (!StrKey.isValidEd25519PublicKey(address)) throw new Error('cast.json: not a public address, so nothing was written');
  }
  for (const { email } of Object.values(cast.people ?? {})) if (!/^[^@\s]+@inbox\.test$/.test(email ?? '')) throw new Error('cast.json: not a test inbox, so nothing was written');
};

/** `by`: 'request' or 'browser'. `rigTime`: the rig's own clock now, as a Date. */
export function createRecord(dir, { by, commit, rigTime }) {
  mkdirSync(join(dir, 'observer'), { recursive: true, mode: 0o700 });
  const written = new Set();
  const keptOut = new Set();
  const acts = [];
  let cast = { projects: {} };
  const append = (name, line) => appendFileSync(join(dir, name), JSON.stringify(line) + '\n', { mode: 0o600 });
  const saveCast = () => {
    mayBeWritten(cast);
    writeFileSync(join(dir, 'cast.json'), JSON.stringify(cast, null, 2) + '\n', { mode: 0o600 });
  };
  const table = (stage) => acts.filter((act) => stage === undefined || act.stage === stage);

  return {
    dir,
    table,
    /** Words that must never reach the record: a note as it was typed, a ticket's code. */
    keepOut: (...words) => words.forEach((word) => keptOut.add(word)),
    cast(next) {
      mayBeWritten(next);
      cast = { ...next, projects: cast.projects };
      saveCast();
    },
    project(name, id) {
      cast.projects[name] = { id };
      saveCast();
    },
    /**
     * One act of one person. `work` is given a note to fill in: presses (1), asked_wallet (0), said, observed, outcome
     * ('done'), evidence, and person when the plan could not know who it would be. When it throws, the failure is written
     * down and StepFailed is thrown. An act of two people at once (`people`, one for each key) has a line for each, with
     * the presses of that person (`pressed`, by name).
     */
    async act(step, work) {
      const again = step.keys.find((key) => written.has(key));
      if (again) throw new Error(again + ' is already in the record; a key is written once');
      const note = { presses: 1, asked_wallet: 0, said: null, observed: null, outcome: 'done', evidence: null };
      const started = new Date();
      let failure = null;
      try {
        await work(note);
      } catch (error) {
        failure = error;
        note.outcome = 'failed';
        note.observed = error instanceof Error ? error.message : String(error);
      }
      const ended = new Date();
      const words = (text) => plainWords(text, keptOut);
      const actor = note.person ?? step.person;
      step.keys.forEach((key, i) => {
        written.add(key);
        append('run-record.jsonl', {
          key, person: step.people?.[i] ?? actor, by, started: started.toISOString(), ended: ended.toISOString(), rig_time: rigTime().toISOString(),
          outcome: note.outcome, presses: step.people ? (note.pressed?.[step.people[i]] ?? 0) : note.presses, asked_wallet: askedOn(key, step.keys, note.asked_wallet), said: words(note.said),
        });
      });
      const act = {
        build: commit, stage: step.stage, person: step.people?.join(' and ') ?? actor, action: step.keys.join(' + '), expected: step.expected,
        observed: words(note.observed) ?? 'as expected', outcome: note.outcome, seconds: Math.round((ended - started) / 100) / 10,
        evidence: words(note.evidence) ?? 'api.log ' + started.toISOString() + ' to ' + ended.toISOString(),
      };
      acts.push(act);
      if (failure) throw new StepFailed(act.action + ' (' + act.person + '): ' + act.observed, { cause: failure });
      return act;
    },
    /** The end of a stage: written once no payout is queued or in flight. */
    async mark(stage, { payoutsOpen, ledger, limitMs = 120_000, pollMs = 1000 }) {
      const deadline = Date.now() + limitMs;
      for (let open = await payoutsOpen(); open > 0; open = await payoutsOpen()) {
        if (Date.now() > deadline) throw new Error('Stage ' + stage + ' has no mark: after ' + Math.round(limitMs / 1000) + ' s ' + open + ' payouts are still queued or in flight');
        await pause(pollMs);
      }
      const line = { stage, ledger: await ledger(), at: new Date().toISOString(), rig_time: rigTime().toISOString(), commit };
      append('marks.jsonl', line);
      return line;
    },
    /**
     * Waits for the observer's word on a stage, a file beside the marks: observer/<stage>.ok lets the run go on,
     * observer/<stage>.refused ends it at once. What the observer found is not read here.
     */
    async observed(stage, { limitMs, pollMs = 1000 }) {
      const ok = join(dir, 'observer', stage + '.ok');
      const refused = join(dir, 'observer', stage + '.refused');
      const deadline = Date.now() + limitMs;
      for (;;) {
        if (existsSync(refused)) throw new Error('The observer refused stage ' + stage + '. What it found is in ' + join(dir, 'observer', stage + '.json'));
        if (existsSync(ok)) return;
        if (Date.now() > deadline) throw new Error('There was no answer from the observer for stage ' + stage + ' in ' + Math.round(limitMs / 60_000) + ' minutes (it would be the file ' + ok + ')');
        await pause(pollMs);
      }
    },
  };
}
