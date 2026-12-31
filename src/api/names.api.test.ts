import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearSessionToken, getSessionToken } from '@/lib/session';
import { GUEST_A, mockApi, requestsOf } from '@/test/apiMocks';
import { holdNext, owner, reserved, signInIdentity } from '@/test/identityFixture';
import { refreshContact, fetchNameOwner, lookupName, reserveName, setNameVisibility, saveNamedContact } from './names.api';

beforeEach(() => signInIdentity());
afterEach(() => {
  clearSessionToken();
  vi.unstubAllGlobals();
});

const match = { name: 'Caps_01', network: owner.network, wallet: GUEST_A };

it('uses the current Studio session and sends only exact contract fields, including the displayed address', async () => {
  const api = mockApi({
    'GET /api/names/me': { body: owner },
    'POST /api/names/me': { status: 201, body: reserved },
    'PUT /api/names/visibility': { body: { ...owner, profile: { ...reserved.profile, discoverable: true } } },
    'POST /api/names/lookup': { body: match },
    'POST /api/contacts': { status: 201, body: { id: 'c1', ...match, displayName: 'Fixture', label: 'verified' } },
  });
  expect(await fetchNameOwner()).toEqual(owner);
  expect(await reserveName('Orbit_7')).toEqual(reserved);
  expect((await setNameVisibility(true)).profile?.discoverable).toBe(true);
  expect(await lookupName('Caps_01')).toEqual(match);
  expect((await saveNamedContact({ displayName: 'Fixture' }, match)).label).toBe('verified');
  expect(requestsOf(api)).toEqual([
    { key: 'GET /api/names/me' },
    { key: 'POST /api/names/me', body: { name: 'Orbit_7' } },
    { key: 'PUT /api/names/visibility', body: { discoverable: true } },
    { key: 'POST /api/names/lookup', body: { name: 'Caps_01' } },
    { key: 'POST /api/contacts', body: { displayName: 'Fixture', name: 'Caps_01', wallet: GUEST_A } },
  ]);
  expect(api.mock.calls.every(([, init]) =>
    new Headers(init?.headers).get('Authorization') === 'Bearer ' + getSessionToken())).toBe(true);
});

it('remembers an owner 404 only until the next sign-in, even for the same wallet', async () => {
  const api = mockApi({ 'GET /api/names/me': [{ status: 404 }, { body: owner }] });
  expect(await fetchNameOwner()).toBeNull();
  expect(await fetchNameOwner()).toBeNull();
  expect(requestsOf(api)).toHaveLength(1);
  signInIdentity();
  expect(await fetchNameOwner()).toEqual(owner);
});

it('keeps lookup misses distinct from feature off and retries a failed owner read', async () => {
  mockApi({
    'POST /api/names/lookup': { status: 404, body: { error: 'no_match' } },
    'GET /api/names/me': [{ status: 503, body: { error: 'not_checked' } }, { body: owner }],
  });
  await expect(lookupName(match.name)).rejects.toMatchObject({ code: 'no_match' });
  await expect(fetchNameOwner()).rejects.toMatchObject({ code: 'not_checked' });
  expect(await fetchNameOwner()).toEqual(owner);
});

it('expires the refused session on a 401', async () => {
  mockApi({ 'GET /api/names/me': { status: 401 } });
  await expect(fetchNameOwner()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
  expect(!!getSessionToken()).toBe(false);
});

it('rejects another owner, a changed spelling or network and a malformed address', async () => {
  mockApi({
    'GET /api/names/me': { body: { ...owner, wallet: GUEST_A } },
    'POST /api/names/lookup': [
      { body: { ...match, name: 'caps_ol' } }, { body: { ...match, network: 'other simulation' } },
      { body: { ...match, wallet: 'G' } },
    ],
  });
  await expect(fetchNameOwner()).rejects.toThrow();
  for (let i = 0; i < 3; i++) await expect(lookupName(match.name)).rejects.toThrow();
});

it('accepts changes to capitals alone and keeps the returned spelling', async () => {
  mockApi({ 'POST /api/names/lookup': { body: match } });
  expect(await lookupName('caps_01')).toEqual(match);
});

it('refreshes a single saved row by id, checking the returned owner, network, id and wallet', async () => {
  const row = { id: 'c1', displayName: 'Fixture', ownerWallet: owner.wallet, ...match, label: 'verified' as const, ageSeconds: 1 };
  const api = mockApi({ 'POST /api/contacts/c1/check': [
    { body: row }, { body: { ...row, id: 'c2' } }, { body: { ...row, network: 'another simulation' } },
    { body: { ...row, ownerWallet: GUEST_A } }, { body: { ...row, wallet: owner.wallet } },
  ] });
  const signal = new AbortController().signal;
  expect(await refreshContact(row, signal)).toEqual(row);
  for (let i = 0; i < 4; i++) await expect(refreshContact(row, signal)).rejects.toThrow();
  expect(requestsOf(api).every(r => r.key === 'POST /api/contacts/c1/check' && !r.body)).toBe(true);
  expect(api.mock.calls.every(([, init]) =>
    new Headers(init?.headers).get('Authorization') === 'Bearer ' + getSessionToken())).toBe(true);
});

it('rejects a held lookup across generations even when the original session value returns', async () => {
  const api = mockApi({ 'POST /api/names/lookup': { body: match } });
  const original = getSessionToken();
  const release = holdNext(api);
  const pending = lookupName(match.name);
  signInIdentity(GUEST_A);
  signInIdentity();
  expect(getSessionToken() === original).toBe(true);
  release();
  await expect(pending).rejects.toThrow(/could not be confirmed/);
  expect(await lookupName(match.name)).toEqual(match);
});
