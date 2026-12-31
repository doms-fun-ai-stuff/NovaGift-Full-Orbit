/**
 * The real server.ts, imported as it is, with an NFT route module that cannot be
 * loaded. In a test it does not listen and never reaches the database.
 *
 * Not shown here: that the sweep starts with PASS_NFT_RECONCILE=1 alone. That
 * happens after listening, so only a scenario of scripts/pass-nft/journey.mjs can
 * prove it, and none does yet.
 */
import './server-env.js';
import { afterAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { logger } from '../../../log.js';

const PRIVATE_PATH = '/home/someone/ticketNft.ts';

vi.mock('../../../../routes/ticketNft.js', () => {
  throw Object.assign(new Error(`cannot load ${PRIVATE_PATH}`), { code: 'ERR_MODULE_NOT_FOUND' });
});

afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the server when the NFT routes cannot be loaded', () => {
  it('starts anyway, notes it by code, and the door answers', async () => {
    vi.stubEnv('TICKET_EVENTS', '1');
    vi.stubEnv('PASS_NFT', '1');
    const logged = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    const { default: app } = await import('../../../../server.js');

    const calls: unknown[][] = logged.mock.calls;
    const notes = calls.filter(([fields]) => (fields as { code?: unknown } | null)?.code === 'nft_routes_not_loaded');
    expect(notes).toHaveLength(1);
    expect(JSON.stringify(notes)).not.toContain(PRIVATE_PATH);

    // The door's own refusal of an incomplete scan: its routes are mounted.
    const scan = await request(app).post('/api/tickets/gate/scan').send({});
    expect(scan.status).toBe(400);
    expect(scan.body).toEqual({ error: 'validation_failed', message: 'This check is incomplete. Start a new scan.' });
  }, 60_000);
});
