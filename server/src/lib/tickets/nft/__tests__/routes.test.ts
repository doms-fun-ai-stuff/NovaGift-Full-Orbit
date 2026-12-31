import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { StrKey, TransactionBuilder, type Keypair } from '@stellar/stellar-sdk';
import {
  COLLECTION,
  COOKIE,
  EDITION,
  EVENT,
  EVENT_NAME,
  GUEST,
  ISSUED_HASH,
  ORGANIZER,
  SESSION,
  deployment,
  issuer,
  mintRow,
  otherWallet,
  pendingRow,
  prisma,
  rows,
  startPilot,
  wallet,
} from './pilot-fixture.js';
import ticketNftRoutes from '../../../../routes/ticketNft.js';
import { mintSession } from '../../../jwt.js';
import { issueChallenge, type ChallengeStore } from '../challenge.js';
import { TESTNET_PASSPHRASE, nftConfig } from '../config.js';

vi.mock('../db.js', async () => ({ nftDb: (await import('./pilot-fixture.js')).nftDb }));
/** The picture itself is checked in the tests of artwork.ts; here it is the recorded one. Everything else of the module is real. */
vi.mock('../artwork.js', async (original) => ({
  ...(await original<typeof import('../artwork.js')>()),
  artworkVerified: async () => true,
}));
/** The door's connections. If anything these routes load asks for them, however indirectly, no test here runs. */
vi.mock('../../../../db/client.js', () => {
  throw new Error('the NFT routes loaded the shared database client');
});

/** Behind a proxy on this machine, so that a test can be a client of its own: calls are counted per client. */
const app = express().set('trust proxy', 'loopback').use(express.json()).use('/api/tickets', ticketNftRoutes);
let clients = 0;
const newClient = () => (clients += 1);
const address = () => `10.0.0.${clients}`;

/** A call of the guest's own live session. */
const call = (body: object) =>
  request(app)
    .post('/api/tickets/guest/wallet/nft')
    .set('X-Forwarded-For', address())
    .send({ session: SESSION, edition: EDITION, ...body });
/** A call of a device that remembers the guest, without a session. */
const fromDevice = (body: object) =>
  request(app)
    .post('/api/tickets/guest/wallet/nft')
    .set('X-Forwarded-For', address())
    .set('Cookie', COOKIE)
    .send({ edition: EDITION, ...body });
/** The organizer's switch. */
const pilotCall = (enabled: boolean, owner = ORGANIZER) =>
  request(app)
    .post('/api/tickets/nft/pilot')
    .set('Authorization', `Bearer ${mintSession(owner)}`)
    .send({ eventId: EVENT, guestId: GUEST, enabled });
const readMetadata = (collection = COLLECTION, number = '7') => request(app).get(`/api/tickets/nft/${collection}/${number}`);

const unusedStore: ChallengeStore = {
  requestedWallet: async () => null,
  dropOlder: async () => undefined,
  add: async () => undefined,
  find: async () => null,
  consume: async () => 'used',
};

/** What the page sends to ask for the NFT with this wallet: a genuine proof, signed by it. */
async function proofOf(key: Keypair) {
  const config = nftConfig();
  if (!config.on) throw new Error('the pilot settings are not complete');
  const eligible = { ok: true as const, admissionId: 'admission-1', deployment: { id: 'deployment-1' } };
  const { xdr, networkPassphrase } = await issueChallenge(unusedStore, config, eligible, 'session-1', key.publicKey());
  const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase);
  tx.sign(key);
  return { action: 'request', destination: key.publicKey(), consent: 'v2', signedXdr: tx.toXDR() };
}

const challengeFor = (key: Keypair) => ({ action: 'challenge', destination: key.publicKey() });

const chosen = wallet.publicKey();
const CONFLICT = {
  error: 'destination_conflict',
  message: 'This keepsake already has a request for another wallet. It cannot be changed.',
  conflict: { wallet: `${chosen.slice(0, 6)}…${chosen.slice(-6)}` },
};

function isConflict(res: request.Response) {
  expect(res.status).toBe(409);
  expect(res.body).toEqual(CONFLICT);
  for (const kept of [chosen, ISSUED_HASH, COLLECTION, 'novapass.invalid', '#7']) expect(res.text).not.toContain(kept);
}

beforeEach(() => {
  startPilot();
  newClient();
  vi.stubEnv('RIG_MODE', '');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('the ledger was asked');
    })
  );
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => vi.unstubAllEnvs());

describe('a second wallet for a keepsake that has a request', () => {
  const situations: Array<[string, () => void]> = [
    ['nothing else in the way', () => undefined],
    ['the check-in on hold', () => (rows.dispute = 'HOLD')],
    ['the pilot switched off', () => (rows.pilot = false)],
    ['a key that cannot be used', () => vi.stubEnv('PASS_NFT_CHALLENGE_SECRET', 'unused')],
  ];

  it.each(situations)('asks for a challenge and gets the conflict, with %s', async (_name, arrange) => {
    for (const row of [mintRow(), pendingRow()]) {
      rows.mint = row;
      arrange();
      isConflict(await call(challengeFor(otherWallet)));
      expect(rows.writes).toEqual([]);
    }
  });

  it.each(situations)('sends its own genuine proof and gets the conflict, with %s', async (_name, arrange) => {
    const proof = await proofOf(otherWallet);
    rows.mint = mintRow();
    arrange();
    isConflict(await call(proof));
    expect(rows.writes).toEqual([]);
  });

  it('gets the conflict and no challenge when the request is made while the challenge is', async () => {
    rows.whenChallenged = () => (rows.mint = mintRow());
    const res = await call(challengeFor(otherWallet));
    isConflict(res);
    expect(rows.writes).toContain('challenge');
  });

  it('is never shown the request when the call does not name its wallet', async () => {
    const { signedXdr } = await proofOf(otherWallet);
    rows.mint = mintRow();
    vi.stubEnv('PASS_NFT_CHALLENGE_SECRET', 'unused');
    const res = await call({ action: 'request', consent: 'v2', signedXdr });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'nft_unavailable', message: 'Save as NFT is not available right now.' });
  });
});

describe('the wallet of the request itself', () => {
  it('gets the request back when the same proof is sent again after a lost reply', async () => {
    const proof = await proofOf(wallet);
    rows.mint = mintRow();
    const res = await call(proof);
    expect(res.status).toBe(200);
    expect(res.body.nft).toMatchObject({ state: 'saved', destination: chosen, txHash: ISSUED_HASH });
    expect(rows.writes).toEqual([]);
  });

  it('is shown the request instead of a new challenge', async () => {
    rows.mint = mintRow();
    const res = await call(challengeFor(wallet));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: 'nft_unavailable', nft: { state: 'saved', destination: chosen } });
  });

  it('gets a challenge while there is no request', async () => {
    const res = await call(challengeFor(wallet));
    expect(res.status).toBe(200);
    expect(res.body.nft).toMatchObject({ state: 'none', available: true });
    expect(Object.keys(res.body.challenge).sort()).toEqual(['expiresAt', 'networkPassphrase', 'xdr']);
  });
});

describe('a remembered device', () => {
  it('reads the state and one sentence, and may do nothing', async () => {
    const proof = await proofOf(wallet);
    rows.mint = mintRow();
    const res = await fromDevice({ action: 'status' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      nft: {
        state: 'saved',
        message: 'A simulated save is on record for this keepsake. No blockchain was used. Sign in again to see the details.',
      },
    });
    rows.mint = null;
    expect((await fromDevice({ action: 'status' })).body).toEqual({
      nft: {
        state: 'none',
        message:
          'The simulated save as NFT is not available right now. No blockchain is used. Your stub and souvenir are safe in NovaPass.',
      },
    });
    for (const body of [challengeFor(wallet), proof]) {
      const refused = await fromDevice(body);
      expect(refused.status).toBe(401);
      expect(Object.keys(refused.body).sort()).toEqual(['error', 'message']);
      expect(refused.body.error).toBe('session_required');
    }
    expect(rows.writes).toEqual([]);
  });
});

describe('a disputed check-in', () => {
  it('is refused like a guest for whom the pilot is not switched on', async () => {
    rows.dispute = 'HOLD';
    const disputed = await call(challengeFor(wallet));
    rows.dispute = null;
    rows.pilot = false;
    const switchedOff = await call(challengeFor(wallet));
    expect(disputed.status).toBe(409);
    expect(disputed.body).toMatchObject({ error: 'nft_unavailable', nft: { state: 'none', reason: 'not_enabled' } });
    expect(disputed.body).toEqual(switchedOff.body);
    expect(disputed.text).not.toMatch(/review|dispute/i);
  });
});

/** Makes the calls of one database function that `applies` picks wait until `open` is called, and counts them. */
function hold(model: Record<string, any>, name: string, applies: (...args: any[]) => boolean = () => true) {
  const plain = model[name];
  let open = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  const seen = { atWork: 0, most: 0 };
  model[name] = async (...args: unknown[]) => {
    if (!applies(...args)) return plain(...args);
    seen.atWork += 1;
    seen.most = Math.max(seen.most, seen.atWork);
    try {
      await gate;
      return await plain(...args);
    } finally {
      seen.atWork -= 1;
    }
  };
  const restore = () => {
    open();
    model[name] = plain;
  };
  return { seen, open, restore };
}

/** The first thing a guest call does with the database. */
const holdGuests = () => hold(prisma, '$transaction', (_run, options) => options?.isolationLevel === 'RepeatableRead');

describe('many calls at once', () => {
  const routes = [
    { name: 'guests', send: () => call({ action: 'status' }), held: holdGuests, atWork: 2, waiting: 6 },
    {
      name: 'the organizer',
      send: () => pilotCall(true),
      // The whole row, to see who created the event. Every other reader of an event selects a few fields.
      held: () => hold(prisma.ticketEvent, 'findUnique', ({ select }) => select === undefined),
      atWork: 1,
      waiting: 2,
    },
    { name: 'public metadata', send: () => readMetadata(), held: () => hold(prisma.ticketNftMint, 'findFirst'), atWork: 1, waiting: 4 },
  ];

  it.each(routes)('of $name fill their own lane, and the others are answered meanwhile', async ({ name, send, held, atWork, waiting }) => {
    rows.mint = mintRow();
    const { seen, open, restore } = held();
    try {
      const refused: unknown[] = [];
      const calls = Array.from({ length: atWork + waiting + 2 }, async () => {
        const res = await send();
        if (res.status !== 200) refused.push(res.body);
        return res.status;
      });
      await vi.waitFor(() => expect(refused).toHaveLength(2), { timeout: 5_000 });
      expect(seen.atWork).toBe(atWork);
      for (const other of routes) if (other.name !== name) expect((await other.send()).status, other.name).toBe(200);

      open();
      const statuses = await Promise.all(calls);
      expect(statuses.sort()).toEqual([...Array(atWork + waiting).fill(200), 503, 503]);
      const busy = { error: 'nft_busy', message: 'Please try again in a moment.' };
      expect(refused).toEqual([busy, busy]);
      expect(seen.most).toBe(atWork);
    } finally {
      restore();
    }
  });

  it('do not keep the organizer from switching the pilot off', async () => {
    const { seen, open, restore } = holdGuests();
    try {
      const calls = Array.from({ length: 8 }, async () => (await call({ action: 'status' })).status);
      await vi.waitFor(() => expect(seen.atWork).toBe(2), { timeout: 5_000 });
      const res = await pilotCall(false);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ pilot: { eventId: EVENT, enabled: false, simulated: true } });
      expect(rows.pilot).toBe(false);
      expect(rows.writes).toEqual(['pilot off', 'PILOT_DISABLED']);
      open();
      expect(await Promise.all(calls)).toEqual(Array(8).fill(200));
    } finally {
      restore();
    }
  });
});

describe('too many guest calls of one client', () => {
  const status = () => call({ action: 'status' });

  it('are refused after thirty in a minute, before they take a place in the lane', async () => {
    rows.mint = mintRow();
    for (let sent = 1; sent <= 30; sent += 1) expect((await status()).status, `call ${sent}`).toBe(200);
    const { seen, restore } = holdGuests();
    try {
      const res = await status();
      expect(res.status).toBe(429);
      expect(res.body).toEqual({ error: 'rate_limited', message: 'Too many requests. Wait a minute before trying again.' });
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(seen.most).toBe(0);
    } finally {
      restore();
    }
    // The limit is on this one route, and on this one client.
    expect((await readMetadata()).status).toBe(200);
    newClient();
    expect((await status()).status).toBe(200);
  });

  it('count to ten times that only in the local rig, where every browser shares one address', async () => {
    const limit = async () => (await status()).headers['ratelimit-limit'];
    expect(await limit()).toBe('30');
    vi.stubEnv('RIG_MODE', 'sim');
    expect(await limit()).toBe('300');
    vi.stubEnv('NODE_ENV', 'production');
    expect(await limit()).toBe('30');
    vi.stubEnv('NODE_ENV', 'test');
  });
});

describe('the pilot switch', () => {
  it('answers only the wallet that created the event', async () => {
    const res = await pilotCall(false, 'another-wallet');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('event_not_found');
    expect(rows.pilot).toBe(true);
    expect(rows.writes).toEqual([]);
  });

  it('switches the pilot on, once', async () => {
    rows.pilot = false;
    for (let time = 0; time < 2; time += 1) {
      const res = await pilotCall(true);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ pilot: { eventId: EVENT, enabled: true, simulated: true } });
    }
    expect(rows.pilot).toBe(true);
    expect(rows.writes).toEqual(['pilot on', 'PILOT_ENABLED']);
  });

  it.each(['INVITED', 'DECLINED', 'CANCELLED'] as const)('is not switched on for a guest who is %s, and nothing is written', async (status) => {
    rows.pilot = false;
    rows.guestStatus = status;
    const res = await pilotCall(true);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: 'guest_not_confirmed',
      message: 'Save as NFT can be offered once this guest has accepted the invitation.',
    });
    expect(rows.pilot).toBe(false);
    expect(rows.writes).toEqual([]);

    // The guest is all that was in the way.
    rows.guestStatus = 'CONFIRMED';
    expect((await pilotCall(true)).status).toBe(200);
    expect(rows.writes).toEqual(['pilot on', 'PILOT_ENABLED']);
  });

  it('answers a repeat for the guest who has it as before, although that guest is CANCELLED by now', async () => {
    rows.guestStatus = 'CANCELLED';
    const res = await pilotCall(true);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ pilot: { eventId: EVENT, enabled: true, simulated: true } });
    expect(rows.pilot).toBe(true);
    expect(rows.writes).toEqual([]);
  });

  it('names the offer that another guest has before it names a guest who has not accepted', async () => {
    rows.guestStatus = 'INVITED';
    const own = prisma.ticketNftPilot.findUnique;
    prisma.ticketNftPilot.findUnique = async () => ({ id: 1, eventId: EVENT, guestId: 'guest-2', enabledBy: ORGANIZER });
    try {
      const res = await pilotCall(true);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('pilot_already_set');
      expect(rows.writes).toEqual([]);
    } finally {
      prisma.ticketNftPilot.findUnique = own;
    }
  });

  it('is switched off without a question about the guest', async () => {
    rows.guestStatus = 'CANCELLED';
    const { seen, open, restore } = hold(prisma.ticketGuest, 'findUnique');
    open(); // nothing has to wait: this only counts
    try {
      expect((await pilotCall(false)).status).toBe(200);
      expect(seen.most).toBe(0);
    } finally {
      restore();
    }
    expect(rows.pilot).toBe(false);
    expect(rows.writes).toEqual(['pilot off', 'PILOT_DISABLED']);
  });

  /** As onTestnet in scripts/pass-nft/testnet-settings.mjs: these go over the rig's settings, and the rest stays. */
  const testnet = {
    PASS_NFT_LEDGER: 'testnet',
    PASS_NFT_RPC_URL: 'http://127.0.0.1:9',
    PASS_NFT_NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
    PASS_NFT_TESTNET_APPROVAL: 'a test, no network',
    PASS_NFT_COLLECTION: StrKey.encodeContract(Buffer.alloc(32, 7)),
    PASS_NFT_ISSUER_SECRET: issuer.secret(),
  };

  it.each<[string, Record<string, string>, object, boolean]>([
    ['the stand-in', {}, { on: true, ledger: 'simulated' }, true],
    ['Stellar Testnet', testnet, { on: true, ledger: 'testnet' }, false],
    ['not usable', { PASS_NFT_LEDGER: 'another' }, { on: false, reason: 'misconfigured' }, false],
  ])('says each time whether it is a simulation: the ledger is %s', async (_ledger, settings, config, simulated) => {
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
    expect(nftConfig()).toMatchObject(config);
    // The gifts' own network is the simulator in every one of these cases. It must not be what is answered.
    expect(process.env.HORIZON_URL).toBe('http://127.0.0.1:9');
    rows.pilot = false;
    // Switched on twice, then off twice: the second call of each changes nothing and is answered the same.
    for (const enabled of [true, true, false, false]) {
      const res = await pilotCall(enabled);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ pilot: { eventId: EVENT, enabled, simulated } });
    }
    expect(rows.pilot).toBe(false);
  });
});

describe('public metadata', () => {
  const read = readMetadata;

  it('calls a simulated keepsake a simulation, and holds nothing about the guest', async () => {
    rows.mint = mintRow();
    const res = await read();
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.body).toEqual({
      name: `${EVENT_NAME} keepsake #7 (simulation)`,
      description: `Simulation. Not on any blockchain. A keepsake of an evening at ${EVENT_NAME}. It grants no admission, re-entry, payment or perk.`,
      image: 'http://127.0.0.1:33023/pass-nft/after-hours-midnight-vinyl.png',
      attributes: [
        { trait_type: 'Event', value: EVENT_NAME },
        { trait_type: 'Artwork', value: 'Midnight Vinyl' },
        { trait_type: 'Ledger', value: 'Simulation (no blockchain)' },
        { display_type: 'number', trait_type: 'Edition', value: 7 },
      ],
    });
  });

  it('answers for the configured deployment only, not for the same name on another ledger or network', async () => {
    const elsewhere = [
      deployment({ ledger: 'local', networkPassphrase: 'Standalone Network ; February 2017' }),
      deployment({ ledger: 'testnet' }),
      deployment({ networkPassphrase: 'Another network' }),
    ];
    for (const other of elsewhere) {
      rows.mint = mintRow({ ledger: other.ledger, deployment: other });
      expect((await read()).status).toBe(404);
    }
    rows.mint = mintRow({ deployment: deployment({ collection: 'another-collection' }) });
    expect((await read('another-collection')).status).toBe(404);
  });

  it('answers only once it was saved, while the deployment is active, and for a whole number', async () => {
    for (const row of [
      pendingRow(),
      mintRow({ status: 'BLOCKED' }),
      mintRow({ deployment: deployment({ state: 'LOST' }) }),
      mintRow({ deployment: deployment({ state: 'OUT_OF_STEP' }) }),
    ]) {
      rows.mint = row;
      const res = await read();
      expect(res.status).toBe(404);
      expect(res.body.error).toBe('not_found');
      expect(res.headers['cache-control']).toBe('private, no-store');
    }
    rows.mint = mintRow();
    for (const number of ['0', '07', '7.0', '-7', '8', '4294967296']) expect((await read(COLLECTION, number)).status).toBe(404);
  });
});
