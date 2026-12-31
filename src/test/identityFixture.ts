import { NETWORK_PASSPHRASE as network } from '@/config/stellar';
import { setSessionToken } from '@/lib/session';
import { useWalletStore } from '@/stores/useWalletStore';
import { HOST, mockApi, SETTINGS_KEY } from './apiMocks';
import { fakeSessionToken } from './auraFixture';

export const owner = { wallet: HOST, network, profile: null };
export const reserved = { ...owner, profile: { name: 'Orbit_7', discoverable: false } };

// Unsigned fixture for the real session reader. Never log or snapshot request headers.
export function identitySession(sub = HOST, passphrase = network, accountStatus = 'active', exp?: number) {
  const claims = { sub, network: passphrase, accountStatus, exp };
  return fakeSessionToken(sub).replace(/\.[^.]+\./, '.' + btoa(JSON.stringify(claims)) + '.');
}

export function signInIdentity(wallet = HOST, accountStatus = 'active') {
  useWalletStore.setState({ connected: true, publicKey: wallet, walletType: 'xbull', accountUnconfirmed: false });
  setSessionToken(identitySession(wallet, network, accountStatus));
}

export function mockNamesApi(routes: Parameters<typeof mockApi>[0]) {
  return mockApi({ [SETTINGS_KEY]: { body: { verifiedNames: true } }, ...routes });
}

// Hold one HTTP answer, even if the caller aborts while it is buffered.
export function holdNext(api: ReturnType<typeof mockApi>) {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const respond = api.getMockImplementation()!;
  api.mockImplementationOnce(async (...args) => {
    const answer = await respond(...args);
    await wait;
    return answer;
  });
  return release;
}
