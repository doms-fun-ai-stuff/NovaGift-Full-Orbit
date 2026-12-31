import { afterEach, describe, expect, it, vi } from 'vitest';
import { databaseProblem, requireThrowawayDatabase, THROWAWAY_DATABASES } from './helpers/throwaway-database';

const at = (name: string) => `postgresql://someone:hidden@db.example.invalid:6543/${name}?schema=public`;
const asked = (NOVAGIFT_RUN_DATABASE_URL?: string) => databaseProblem({ RUN_DB_TESTS: 'true', NOVAGIFT_RUN_DATABASE_URL });

describe('RUN_DB_TESTS=true needs a database made for the run', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each(THROWAWAY_DATABASES)('%s passes when a launcher hands it over', (name) => {
    expect(asked(at(name))).toBeNull();
    expect(asked(`postgres://postgres@127.0.0.1:5432/${name}`)).toBeNull();
  });

  it.each(['novagift', 'novagift_sim', 'novagift_testnet', 'postgres', 'novagift_test2', 'NOVAGIFT_TEST'])('%s stops, and only its name is told', (name) => {
    const problem = asked(at(name));
    expect(problem).toContain(`the database "${name}" is not one made for them; use npm run test:studio:db`);
    for (const part of ['someone', 'hidden', 'db.example.invalid', '6543', 'postgresql:']) expect(problem).not.toContain(part);
  });

  it.each([
    ['no address', 'unused'],
    ['a file', 'file:./novagift_test'],
    ['no name', 'postgresql://someone:hidden@127.0.0.1:5432'],
    ['two names', at('novagift_test/novagift')],
    ['a password with a slash', 'postgresql://someone:12/hidden@127.0.0.1/novagift_test'],
    ['a password with a slash and a question mark', 'postgresql://someone:12/novagift_test?hidden@127.0.0.1/novagift'],
  ])('an address that cannot be read stops: %s', (_what, address) => {
    const problem = asked(address);
    expect(problem).toContain('a database whose name cannot be read');
    expect(problem).not.toMatch(/someone|hidden|127\.0\.0\.1|unused|file:/);
  });

  it.each([undefined, ''])('a right name in DATABASE_URL alone (launcher: %s) stops', (handed) => {
    vi.stubEnv('RUN_DB_TESTS', 'true');
    vi.stubEnv('NOVAGIFT_RUN_DATABASE_URL', handed);
    vi.stubEnv('DATABASE_URL', at('novagift_test'));
    expect(requireThrowawayDatabase).toThrow(/run only on a database made for them; use npm run test:studio:db\.$/);
  });

  it('every file starts with the address of the run, whatever the one before left behind', () => {
    vi.stubEnv('RUN_DB_TESTS', 'true');
    vi.stubEnv('NOVAGIFT_RUN_DATABASE_URL', at('novagift_test'));
    for (const left of ['file:./test.db', at('novagift')]) {
      vi.stubEnv('DATABASE_URL', left);
      vi.stubEnv('DIRECT_URL', left);
      requireThrowawayDatabase();
      expect([process.env.DATABASE_URL, process.env.DIRECT_URL]).toEqual([at('novagift_test'), at('novagift_test')]);
    }
  });

  it.each([undefined, '', 'false', 'TRUE'])('without the switch (%s) nothing is asked and nothing is set, as the suites are skipped', (RUN_DB_TESTS) => {
    for (const address of [undefined, 'unused', at('novagift')]) expect(databaseProblem({ RUN_DB_TESTS, NOVAGIFT_RUN_DATABASE_URL: address })).toBeNull();
    vi.stubEnv('RUN_DB_TESTS', RUN_DB_TESTS);
    vi.stubEnv('NOVAGIFT_RUN_DATABASE_URL', at('novagift_test'));
    vi.stubEnv('DATABASE_URL', 'left as it is');
    requireThrowawayDatabase();
    expect(process.env.DATABASE_URL).toBe('left as it is');
  });
});
