/**
 * Database tests empty whole tables. Server test setup requires an approved database name in
 * NOVAGIFT_RUN_DATABASE_URL and restores both connection addresses before each file. Use the supplied launchers.
 * Never export this variable yourself.
 */
export const THROWAWAY_DATABASES = [
  'novagift_dbtests', // npm run test:studio:db (scripts/rehearsal/db-suites.mjs)
  'novagift_test', // the manual database run on GitHub
];
const USE = 'use npm run test:studio:db';

/** The name of the database in a PostgreSQL address, or null when it cannot be told for certain. */
function databaseIn(address: string): string | null {
  try {
    const { protocol, username, pathname } = new URL(address);
    if (protocol !== 'postgresql:' && protocol !== 'postgres:') return null;
    // An @ without a user: a password with an unescaped sign was cut in two, and what looks like the name is part of it.
    if (address.includes('@') && !username) return null;
    return /^\/([A-Za-z0-9_-]{1,63})$/.exec(pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Why this run may not go on, or null. Names the database, never its address. */
export function databaseProblem(env: { RUN_DB_TESTS?: string; NOVAGIFT_RUN_DATABASE_URL?: string }): string | null {
  if (env.RUN_DB_TESTS !== 'true') return null;
  const address = env.NOVAGIFT_RUN_DATABASE_URL;
  if (!address) return `Stopped before any test connects: these tests empty whole tables and run only on a database made for them; ${USE}.`;
  const name = databaseIn(address);
  if (name && THROWAWAY_DATABASES.includes(name)) return null;
  const given = name ? `the database "${name}"` : 'a database whose name cannot be read';
  return `Stopped before any test connects: these tests empty whole tables, and ${given} is not one made for them; ${USE}.`;
}

/**
 * Called by setup.ts before every test file. All files share one process, and some regular tests leave a made-up address
 * behind: each file starts with the address of the run again.
 */
export function requireThrowawayDatabase(): void {
  if (process.env.RUN_DB_TESTS !== 'true') return;
  const problem = databaseProblem(process.env);
  if (problem) throw new Error(problem);
  process.env.DATABASE_URL = process.env.NOVAGIFT_RUN_DATABASE_URL;
  process.env.DIRECT_URL = process.env.NOVAGIFT_RUN_DATABASE_URL;
}
