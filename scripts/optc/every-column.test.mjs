// Every filled column of every stored row, and every figure of the pages' record, changed one at a time: no such change
// may leave a case standing, apart from the ones named below with their reason.
import assert from 'node:assert/strict';
import test from 'node:test';
import { scenario } from './test-fixture.mjs';

const paid = async (id, end) => {
  const s = await scenario({ id });
  await s.swap();
  s.mark('ready');
  s.deposit();
  s.mark('funded');
  s.activate();
  s.payout(1);
  s.mark('paid');
  end(s);
  return s;
};
const CASES = {
  maya: () => paid('maya', (s) => s.openThanks(s.thank())),
  hold: () => paid('hold', (s) => (s.save(), s.close())),
  expire: () =>
    paid('expire', (s) => {
      s.save();
      s.close();
      s.snap.at = new Date(+s.snap.at + 6000);
      s.mark('expired');
      s.payout();
      s.mark('refunded');
    }),
  'over-cap': async () => {
    const s = await scenario({ id: 'over-cap' });
    await s.swap({ execution: '2' });
    s.mark('over-cap');
    return s;
  },
  leave: async () => {
    const s = await scenario({ id: 'leave' });
    await s.swap();
    s.mark('ready');
    s.prepareDeposit(s.event.conversions[0]);
    s.mark('declined-deposit');
    s.mark('resume');
    return s;
  },
  direct: async () => {
    const s = await scenario({ id: 'direct' });
    s.deposit();
    s.mark('funded');
    s.activate();
    return s;
  },
};
const MEANS_NOTHING = [
  /\.project\.(kind|assetCode) /, // compared when the row is read (rig.mjs), before this point
  /^event\.codes\.\d+\.claimPass/, // only in the made-up record; the exporter reads the spots by project
  /\.conversionId /, // the rows are read through the database's own link
  /\.project\.status /, // a fixed list of the database; the made-up record can hold anything
  /(claimPasses|^jobs)\.\d+\.id /, // an internal name: nothing about money, state or time
  /^jobs\.\d+\.dedupeKey -> .+x$/, // the free end of the key of a refund
  /\.payload\.requestedAsset -> null$/, // an empty request means XLM
  /^pages\..*\.(t|until) -> [+-]1$/, // one millisecond
  /^pages\.receipts\.\d+\.amountXlm -> null$/, // two genuine notices of a deposit name no amount; of any other receipt it is refused (evidence-review)
  /^pages\.thanks\.markedAllRead -> \+1$/, // where no thank-you is read, so that it can stand for nothing
];

/** Other values of the same kind, and none at all. A column that is empty gets one of each kind. */
function others(value) {
  if (value === null) return [['a number', 1n], ['text', 'x'], ['a time', new Date()]];
  if (typeof value === 'bigint') return [['+1', value + 1n], ['-1', value - 1n], ['null', null]];
  if (typeof value === 'number') return [['+1', value + 1], ['-1', value - 1], ['null', null]];
  if (typeof value === 'boolean') return [['the opposite', !value]];
  if (value instanceof Date)
    return [['an hour later', new Date(+value + 3_600_000)], ['an hour earlier', new Date(+value - 3_600_000)], ['1970', new Date(1)], ['null', null]];
  if (typeof value !== 'string') return [];
  return /^\d+(\.\d+)?$/.test(value) ? [['+1', String(Number(value) + 1)], ['null', null]] : [[value + 'x', value + 'x'], ['nothing', ''], ['null', null]];
}

function changes(path, holder, visit) {
  for (const [key, value] of Object.entries(holder)) {
    const at = path + '.' + key;
    if (value !== null && typeof value === 'object' && !(value instanceof Date)) changes(at, value, visit);
    else
      for (const [name, other] of others(value)) {
        holder[key] = other;
        visit(at + ' -> ' + name);
        holder[key] = value;
      }
  }
}

for (const [id, make] of Object.entries(CASES))
  test('no column can say something else: ' + id, async () => {
    const s = await make();
    const browser = structuredClone(s.browser());
    const stands = () => s.result(undefined, { browser });
    stands();
    const left = [];
    let tried = 0;
    const visit = (what) => {
      tried += 1;
      try {
        stands();
      } catch {
        return;
      }
      if (!MEANS_NOTHING.some((pattern) => pattern.test(what))) left.push(what);
    };
    changes('event', s.event, visit);
    changes('jobs', s.snap.jobs, visit);
    changes('thanks', s.snap.thanks, visit);
    changes('pages', browser, visit);
    stands();
    assert.ok(tried > 250, 'only ' + tried + ' changes');
    assert.deepEqual(left, []);
  });
