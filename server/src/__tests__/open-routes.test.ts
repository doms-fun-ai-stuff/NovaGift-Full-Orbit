import { afterAll, afterEach, expect, it, vi } from 'vitest';

/**
 * Every path that the server answers, read from the started server's own router. One more or one less and this fails:
 * a new route belongs in this list, with whoever may call it, and an older one that no page calls stays out.
 * What a closed path answers: older-routes.db.test.ts.
 */
vi.mock('../db/client.js', () => ({ prisma: {} }));
afterEach(() => vi.unstubAllEnvs());
afterAll(() => vi.resetModules());

const OPEN = `
GET /api/activity
GET /api/activity/received
GET /api/aura
GET /api/bound-gifts/:locator
POST /api/bound-gifts/:locator/collect
GET /api/bound-gifts/:locator/reply
POST /api/bound-gifts/:locator/reply
GET /api/bound-gifts/sent/:projectId
DELETE /api/contacts
GET /api/contacts
POST /api/contacts
PUT /api/contacts/:id
POST /api/contacts/:id/check
POST /api/contacts/import
POST /api/events
GET /api/health
POST /api/names/lookup
GET /api/names/me
POST /api/names/me
PUT /api/names/visibility
GET /api/notifications
POST /api/notifications/:notificationId/read
POST /api/notifications/mark-all-read
POST /api/outbox/:id/retry
GET /api/outbox/projects/:id/payouts
GET /api/prices
GET /api/qr/:code
POST /api/qr/claim
POST /api/qr/events
PATCH /api/qr/events/:id
POST /api/qr/events/:id/codes
POST /api/qr/events/:id/handouts
POST /api/qr/events/:id/invites
GET /api/qr/passes/:token
POST /api/qr/passes/:token/redeem
POST /api/qr/passes/issue
GET /api/qr/payout-options
GET /api/qr/projects
POST /api/qr/projects
DELETE /api/qr/projects/:id
GET /api/qr/projects/:id
PATCH /api/qr/projects/:id
POST /api/qr/projects/:id/activate
GET /api/qr/projects/:id/claim-passes
POST /api/qr/projects/:id/claim-passes/:passId/resend
POST /api/qr/projects/:id/claim-passes/:passId/revoke
POST /api/qr/projects/:id/deposits
POST /api/qr/projects/:id/deposits/prepare
POST /api/qr/projects/:id/deposits/reconcile
POST /api/qr/projects/:id/deposits/scan
POST /api/qr/projects/:id/end
GET /api/qr/projects/:id/funding
POST /api/qr/projects/:id/funding/conversions/:attemptId/confirm
POST /api/qr/projects/:id/funding/conversions/:attemptId/prepare
POST /api/qr/projects/:id/funding/conversions/quote
POST /api/qr/projects/:id/refund
DELETE /api/qr/projects/:id/run-again
PATCH /api/qr/projects/:id/run-again
POST /api/qr/projects/:id/run-again
POST /api/qr/projects/:id/standard/prepare
POST /api/qr/projects/:id/standard/send
GET /api/qr/settings
POST /api/recipients
DELETE /api/recipients/:id
PATCH /api/recipients/:id
GET /api/recipients/:projectId
POST /api/recipients/bulk
POST /api/thanks/event
GET /api/thanks/gifts/:payoutId
POST /api/thanks/gifts/:payoutId
POST /api/thanks/notifications/:notificationId/open
GET /api/wallet/balances/:account
POST /auth/sep10/challenge
POST /auth/sep10/verify
GET /health
GET /metrics`;
/** Only with TICKET_EVENTS=1. */
const TICKETS = `
GET /api/tickets/events
POST /api/tickets/events
GET /api/tickets/events/:id
POST /api/tickets/events/:id/cancel
POST /api/tickets/events/:id/close
POST /api/tickets/events/:id/devices
POST /api/tickets/events/:id/devices/:deviceId/revoke
POST /api/tickets/events/:id/guests/:guestId/:action
POST /api/tickets/events/:id/invite
POST /api/tickets/events/:id/resolve
GET /api/tickets/events/:id/summary
POST /api/tickets/gate/lookup
POST /api/tickets/gate/pair
POST /api/tickets/gate/recover
POST /api/tickets/gate/scan
POST /api/tickets/gate/status
POST /api/tickets/guest/open
POST /api/tickets/guest/recover
POST /api/tickets/guest/rsvp
POST /api/tickets/guest/view
POST /api/tickets/guest/wallet`;
/** Only with PASS_NFT=1 beside it. */
const KEEPSAKES = `
POST /api/tickets/guest/wallet/nft
GET /api/tickets/nft/:collection/:number
POST /api/tickets/nft/pilot`;
const list = (...texts: string[]) => texts.flatMap((text) => text.trim().split('\n')).sort();

type Layer = { name: string; regexp: RegExp & { fast_slash?: boolean }; handle: { stack?: Layer[] }; route?: { path: string | string[]; methods: Record<string, boolean> } };
/** The path under which Express 4 mounted a router, from the expression that it keeps. */
const mountedAt = ({ regexp }: Layer) => regexp.fast_slash ? '' : regexp.source.replace(/^\^/, '').replace('\\/?(?=\\/|$)', '').replaceAll('\\/', '/');
function pathsOf(stack: Layer[], at = ''): string[] {
  return stack.flatMap((layer) => layer.route
    ? [layer.route.path].flat().flatMap((path) => Object.keys(layer.route!.methods).map((method) => method.toUpperCase() + ' ' + ((at + path).replace(/\/$/, '') || '/')))
    : layer.name === 'router' ? pathsOf(layer.handle.stack ?? [], at + mountedAt(layer)) : []);
}
async function openPaths(switches: Record<string, string>) {
  vi.resetModules();
  for (const name of ['HORIZON_URL', 'SOROBAN_RPC_URL', 'APP_BASE_URL']) vi.stubEnv(name, 'http://127.0.0.1:9');
  for (const name of ['WEB_AUTH_HOME_DOMAIN', 'WEB_AUTH_DOMAIN']) vi.stubEnv(name, 'localhost');
  for (const name of ['DATABASE_URL', 'JWT_SECRET', 'LINK_SIGNING_KEY']) vi.stubEnv(name, 'unused');
  vi.stubEnv('SKIP_SECRET_VALIDATION', 'true');
  for (const name of ['TICKET_EVENTS', 'PASS_NFT', 'ENABLE_TEST_HARNESS', 'ENABLE_AMM']) vi.stubEnv(name, switches[name] ?? '');
  const { default: app } = await import('../server.js');
  return [...new Set(pathsOf((app as unknown as { _router: { stack: Layer[] } })._router.stack))].sort();
}

it('answers these paths and no others', async () => {
  expect(await openPaths({})).toEqual(list(OPEN));
});

it('adds the ticket paths with their switch, and the keepsake paths with theirs', async () => {
  expect(await openPaths({ TICKET_EVENTS: '1' })).toEqual(list(OPEN, TICKETS));
  expect(await openPaths({ TICKET_EVENTS: '1', PASS_NFT: '1' })).toEqual(list(OPEN, TICKETS, KEEPSAKES));
});

it('has no switch that opens an older path again', async () => {
  expect(await openPaths({ PASS_NFT: '1', ENABLE_TEST_HARNESS: 'true', ENABLE_AMM: 'true' })).toEqual(list(OPEN));
});
