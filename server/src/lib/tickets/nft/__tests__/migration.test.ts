/**
 * The text of the migration and of the schema, compared with the rules the
 * design sets for them. Whether PostgreSQL then behaves as intended is shown by
 * the journeys, on a database this migration made.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const CHECKOUT = '../../../../../../';
const read = (file: string) => readFileSync(new URL(CHECKOUT + file, import.meta.url), 'utf8');

/** The statements in order, on one line each, without comments. A semicolon between two $$ belongs to a function's body and ends nothing. */
const statements = (
  read('prisma/migrations/20261227210000_pass_nft/migration.sql')
    .replace(/^\s*--.*$/gm, '')
    .match(/(?:\$\$[\s\S]*?\$\$|[^;])+/g) ?? []
)
  .map((statement) => statement.replace(/\s+/g, ' ').trim())
  .filter(Boolean);

describe('the migration of the NFT tables', () => {
  it('lets no key change or delete anything on its own', () => {
    const keys = statements.filter((statement) => statement.includes('FOREIGN KEY'));
    expect(keys).toHaveLength(3);
    for (const key of keys) expect(key).toMatch(/ON DELETE NO ACTION ON UPDATE NO ACTION$/);

    const schema = read('prisma/schema.prisma');
    const models = [...schema.matchAll(/^model TicketNft\w+ \{[\s\S]*?^\}/gm)].map(([model]) => model).join('\n');
    const relations = models.split('\n').filter((line) => line.includes('@relation(fields:'));
    expect(relations).toHaveLength(3);
    for (const relation of relations) expect(relation).toContain('onDelete: NoAction, onUpdate: NoAction)');
  });

  it('touches one existing table, in one statement, last and with a limit on the wait for its lock', () => {
    const existing = statements.filter((statement) => /"Ticket(?!Nft)\w+"/.test(statement));
    expect(existing).toEqual([expect.stringContaining('REFERENCES "TicketAdmission"("id")')]);
    const at = statements.indexOf(existing[0]);
    expect(statements[at - 1]).toBe("SET lock_timeout = '3s'");
    expect(statements.slice(at + 1)).toEqual(['RESET lock_timeout']);
  });

  it("keeps the issuer's turn until the transaction is resolved, whatever the status of the request", () => {
    const turn = statements.filter((statement) => statement.includes('TicketNftMint_one_live_tx'));
    expect(turn).toEqual([
      'CREATE UNIQUE INDEX "TicketNftMint_one_live_tx" ON "TicketNftMint" ("issuerScope") WHERE "txHash" IS NOT NULL AND "issuedAt" IS NULL',
    ]);
  });

  it('stores a reserved transaction whole or not at all: hash, bytes and latest valid time', () => {
    const whole = statements.filter((statement) => statement.includes('TicketNftMint_tx_whole_check'));
    expect(whole).toEqual([
      'ALTER TABLE "TicketNftMint" ADD CONSTRAINT "TicketNftMint_tx_whole_check" CHECK (("txHash" IS NULL) = ("txXdr" IS NULL) AND ("txHash" IS NULL) = ("txMaxTime" IS NULL))',
    ]);
    // Prisma cannot express it, so the schema has to say that it is there.
    expect(read('prisma/schema.prisma')).toContain('TicketNftMint_tx_whole_check');
  });

  it('refuses every change of what an attempt says about its transaction, and of nothing else', () => {
    const immutable = statements.filter((statement) => statement.includes('TicketNftAttempt_immutable'));
    const fixed = ['id', 'mintId', 'number', 'txHash', 'unsignedXdr', 'txMaxTime', 'createdAt'];
    const changed = fixed.map((column) => `OLD."${column}" IS DISTINCT FROM NEW."${column}"`).join(' OR ');
    expect(immutable).toEqual([
      `CREATE FUNCTION "TicketNftAttempt_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'TicketNftAttempt_immutable: only the outcome of an attempt can be changed'; END; $$`,
      `CREATE TRIGGER "TicketNftAttempt_immutable" BEFORE UPDATE ON "TicketNftAttempt" FOR EACH ROW WHEN ( ${changed} ) EXECUTE FUNCTION "TicketNftAttempt_immutable"()`,
    ]);
    // The schema says it where the model is read, not only in the list at the top.
    expect(read('prisma/schema.prisma')).toMatch(/^\/\/\/.*TicketNftAttempt_immutable.*\n(?:\/\/\/.*\n)*model TicketNftAttempt \{/m);
  });
});
