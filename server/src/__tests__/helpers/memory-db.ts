/**
 * A small in-memory stand-in for the Prisma calls the recipients and contacts
 * routes make, so their access rules can be tested without a database. It
 * understands only the filters those routes use and throws on anything else.
 */
import { randomBytes } from 'node:crypto';

type Row = Record<string, any>;
type Where = Record<string, any>;

function matchesCondition(value: unknown, condition: any): boolean {
  if (condition === null || typeof condition !== 'object' || condition instanceof Date) return value === condition;
  if (condition.isNot === null) return value != null;
  if ('not' in condition) return value !== condition.not;
  if ('in' in condition) return condition.in.includes(value);
  if ('gte' in condition) return value instanceof Date && value >= condition.gte;
  if ('array_contains' in condition) return Array.isArray(value) && value.includes(condition.array_contains);
  if ('contains' in condition) {
    return typeof value === 'string' && value.toLowerCase().includes(String(condition.contains).toLowerCase());
  }
  throw new Error('memory-db: unsupported filter ' + JSON.stringify(condition));
}

export function matches(row: Row, where: Where = {}): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'AND') return (condition as Where[]).every((part) => matches(row, part));
    if (key === 'OR') return (condition as Where[]).some((part) => matches(row, part));
    return matchesCondition(row[key], condition);
  });
}

const newId = () => 'c' + randomBytes(12).toString('hex');

/** One model: rows plus the unique constraints Postgres would enforce (NULLs never collide). */
function model(defaults: Row, unique: string[][] = []) {
  let rows: Row[] = [];
  const collides = (row: Row) =>
    unique.some((fields) =>
      rows.some((other) => other.id !== row.id && fields.every((f) => row[f] !== null && row[f] === other[f]))
    );
  const insert = (data: Row) => {
    const now = new Date();
    const row = { id: newId(), createdAt: now, updatedAt: now, ...defaults, ...stripUndefined(data) };
    if (collides(row)) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    rows.push(row);
    return { ...row };
  };
  const byId = (id: string) => rows.find((row) => row.id === id);
  return {
    rows: () => rows,
    seed: (data: Row) => insert(data),
    reset: () => (rows = []),
    findUnique: async ({ where }: { where: { id: string } }) => (byId(where.id) ? { ...byId(where.id) } : null),
    findFirst: async ({ where }: { where: Where }) => rows.find((row) => matches(row, where)) ?? null,
    findMany: async ({ where, skip = 0, take, orderBy }: {
      where?: Where; skip?: number; take?: number; orderBy?: Row | Row[];
    }) => {
      const found = rows.filter((row) => matches(row, where));
      if (orderBy) found.sort((left, right) => {
        for (const rule of Array.isArray(orderBy) ? orderBy : [orderBy]) {
          const [key, direction] = Object.entries(rule)[0];
          const a = left[key], b = right[key];
          if (a < b || a > b) return (a < b ? -1 : 1) * (direction === 'asc' ? 1 : -1);
        }
        return 0;
      });
      return found.slice(skip, take === undefined ? undefined : skip + take);
    },
    count: async ({ where }: { where?: Where }) => rows.filter((row) => matches(row, where)).length,
    create: async ({ data }: { data: Row }) => insert(data),
    createManyAndReturn: async ({ data }: { data: Row[] }) => data.map(insert),
    createMany: async ({ data, skipDuplicates }: { data: Row[]; skipDuplicates?: boolean }) => {
      let count = 0;
      for (const item of data) {
        try {
          insert(item);
          count += 1;
        } catch (error) {
          if (!skipDuplicates) throw error;
        }
      }
      return { count };
    },
    update: async ({ where, data }: { where: { id: string }; data: Row }) => {
      const row = byId(where.id);
      if (!row) throw Object.assign(new Error('Record not found'), { code: 'P2025' });
      const next = { ...row, ...stripUndefined(data), updatedAt: new Date() };
      if (collides(next)) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      Object.assign(row, next);
      return { ...row };
    },
    delete: async ({ where }: { where: { id: string } }) => {
      const row = byId(where.id);
      rows = rows.filter((other) => other !== row);
      return row;
    },
    updateMany: async ({ where, data }: { where: Where; data: Row }) => {
      const hits = rows.filter((row) => matches(row, where));
      hits.forEach((row) => Object.assign(row, stripUndefined(data), { updatedAt: new Date() }));
      return { count: hits.length };
    },
    deleteMany: async ({ where }: { where: Where }) => {
      const before = rows.length;
      rows = rows.filter((row) => !matches(row, where));
      return { count: before - rows.length };
    },
  };
}

function stripUndefined(data: Row): Row {
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
}

export function createMemoryDb() {
  const ledgers = new Map<string, { fundedAtomic: bigint }>();
  const db = {
    project: model({ ownerWallet: null, assetCode: 'XLM', kind: 'STANDARD' }),
    recipient: model({ email: null, wallet: null, contactId: null, claimPassId: null, envelopeId: null, status: 'DRAFT' }),
    verifiedName: model({ discoverable: false }, [['network', 'wallet'], ['network', 'normalized']]),
    contact: model({ network: 'Test SDF Network ; September 2015', sourceName: null, email: null, wallet: null, ownerWallet: null, tags: [] }, [
      ['ownerWallet', 'email'],
      ['ownerWallet', 'wallet'],
    ]),
    notification: model({ thankYou: null, read: false, readAt: null, envelopeId: null, amountUsd: null, asset: null, actionUrl: null }),
    envelope: model({ recipient: null, sender: null, status: 'PENDING', openedAt: null }),
    $queryRaw: async (sql: TemplateStringsArray, key: string, spelling?: string): Promise<Row[]> => {
      const query = sql.join('?');
      if (query.includes('FROM "VerifiedName"') && query.includes("FOR SHARE")) {
        return db.verifiedName.rows().filter(row => row.network === key && row.discoverable);
      }
      if (query.includes('FROM "VerifiedName"') && query.includes('"network" = ? AND "discoverable" = true')
          && query.includes('lower("name" COLLATE "C") = ?')) {
        return db.verifiedName.rows()
          .filter(row => row.network === key && row.discoverable && row.name.toLowerCase() === spelling)
          .map(({ name, wallet, network }) => ({ name, wallet, network }));
      }
      if (query.includes('AS "delivered"')) return [{ delivered: 0n }]; // the count behind Aura Points: no gift here is paid
      if (!query.includes('"QrEvent"')) throw new Error('memory-db: unexpected raw query');
      const ledger = ledgers.get(key);
      return ledger ? [ledger] : [];
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
    ledgers,
    reset() {
      for (const table of [db.project, db.recipient, db.contact, db.verifiedName, db.notification, db.envelope]) table.reset();
      ledgers.clear();
    },
  };
  return db;
}

export type MemoryDb = ReturnType<typeof createMemoryDb>;
