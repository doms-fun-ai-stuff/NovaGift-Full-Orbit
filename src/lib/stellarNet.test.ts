import { describe, it, expect } from 'vitest';
import { checkStellarUrl, friendbotUrl, horizonEndpoint, isLoopbackUrl, isTestnetHorizon, localSubmissionEndpoint, sameEndpoint, testnetSubmissionEndpoint } from './stellarNet';

describe('checkStellarUrl', () => {
  it('allows https anywhere and http only on loopback', () => {
    expect(checkStellarUrl('https://horizon-testnet.stellar.org')).toEqual({
      url: 'https://horizon-testnet.stellar.org',
      allowHttp: false,
    });
    expect(checkStellarUrl('http://127.0.0.1:24080').allowHttp).toBe(true);
    expect(checkStellarUrl('http://localhost:24080').allowHttp).toBe(true);
    expect(checkStellarUrl('http://[::1]:24080').allowHttp).toBe(true);
  });

  it('refuses http on any other host', () => {
    expect(() => checkStellarUrl('http://horizon.example.com')).toThrow(/loopback/);
    expect(() => checkStellarUrl('http://127.0.0.1.evil.example')).toThrow(/loopback/);
  });
});

describe('horizonEndpoint', () => {
  it('prefers VITE_HORIZON_URL, then the API value, then public Testnet', () => {
    expect(horizonEndpoint('https://api-said.example', { VITE_HORIZON_URL: 'http://127.0.0.1:24080' })).toEqual({
      url: 'http://127.0.0.1:24080',
      allowHttp: true,
    });
    expect(horizonEndpoint('https://api-said.example', {}).url).toBe('https://api-said.example');
    expect(horizonEndpoint(undefined, {}).url).toBe('https://horizon-testnet.stellar.org');
  });
});

describe('friendbotUrl', () => {
  it('reads VITE_FRIENDBOT_URL and keeps the public default', () => {
    expect(friendbotUrl({ VITE_FRIENDBOT_URL: 'http://127.0.0.1:24080/friendbot' })).toBe(
      'http://127.0.0.1:24080/friendbot',
    );
    expect(friendbotUrl({})).toBe('https://friendbot.stellar.org');
    expect(() => friendbotUrl({ VITE_FRIENDBOT_URL: 'http://friendbot.example' })).toThrow();
  });
});

// Where a USDC conversion may be submitted.
describe('isLoopbackUrl and sameEndpoint', () => {
  it('accepts only http or https on localhost, 127.0.0.1 or [::1]', () => {
    for (const url of ['http://127.0.0.1:8000', 'http://localhost:24080/', 'http://[::1]:8000', 'https://localhost:8443']) expect(isLoopbackUrl(url), url).toBe(true);
    for (const url of [
      'https://horizon-testnet.stellar.org',
      'http://10.0.0.5:8000',
      'http://127.0.0.1.example.org:8000',
      'http://localhost.example.org',
      'http://example.org@127.0.0.1:8000', // a user name in front of the host
      'http://127.0.0.1:8000@example.org',
      'ftp://127.0.0.1',
      'not a url',
      '',
      null,
      undefined,
      8000,
    ]) expect(isLoopbackUrl(url), String(url)).toBe(false);
  });

  it('two addresses are the same endpoint only with the same scheme, host, port and path', () => {
    expect(sameEndpoint('http://127.0.0.1:8000', 'http://127.0.0.1:8000/')).toBe(true);
    expect(sameEndpoint('http://127.0.0.1:8000', 'http://127.0.0.1:8001')).toBe(false);
    expect(sameEndpoint('http://127.0.0.1:8000', 'https://127.0.0.1:8000')).toBe(false);
    // localhost can resolve to another loopback address than 127.0.0.1: not treated as equal.
    expect(sameEndpoint('http://127.0.0.1:8000', 'http://localhost:8000')).toBe(false);
    expect(sameEndpoint('http://127.0.0.1:8000', 'http://127.0.0.1:8000/other')).toBe(false);
    expect(sameEndpoint('not a url', 'not a url')).toBe(false);
  });
});

describe('localSubmissionEndpoint', () => {
  const SIM = 'http://127.0.0.1:24080';
  it('is the loopback address the server verified, when this browser names the same one or none', () => {
    expect(localSubmissionEndpoint(SIM, {})).toEqual({ ok: true, url: SIM });
    expect(localSubmissionEndpoint(SIM, { VITE_HORIZON_URL: `${SIM}/` })).toEqual({ ok: true, url: SIM });
  });

  it('refuses when this browser would submit somewhere else (the review\'s reproduction: VITE_HORIZON_URL wins in horizonEndpoint)', () => {
    const env = { VITE_HORIZON_URL: 'https://horizon-testnet.stellar.org' };
    expect(horizonEndpoint(SIM, env).url).toBe('https://horizon-testnet.stellar.org'); // what the signing service used before
    expect(localSubmissionEndpoint(SIM, env)).toEqual({ ok: false, problem: 'browser_elsewhere' });
    expect(localSubmissionEndpoint(SIM, { VITE_HORIZON_URL: 'http://127.0.0.1:9999' })).toEqual({ ok: false, problem: 'browser_elsewhere' });
  });

  it('refuses an address that is not loopback, https or not, and never falls back to public Testnet', () => {
    expect(localSubmissionEndpoint('https://horizon-testnet.stellar.org', {})).toEqual({ ok: false, problem: 'not_loopback' });
    expect(localSubmissionEndpoint('http://127.0.0.1.example.org:8000', {})).toEqual({ ok: false, problem: 'not_loopback' });
    expect(localSubmissionEndpoint(null, {})).toEqual({ ok: false, problem: 'unknown' });
    expect(localSubmissionEndpoint(undefined, { VITE_HORIZON_URL: '' })).toEqual({ ok: false, problem: 'unknown' });
  });

  it('an answer that names no verified address is never replaced by this browser\'s own address (v1.4 answers only)', () => {
    // Before v1.4 the server named no address and this browser's own loopback address stood in for it. Every
    // server names it now, so an answer without one names none: nothing may be submitted for this route.
    expect(localSubmissionEndpoint(null, { VITE_HORIZON_URL: SIM })).toEqual({ ok: false, problem: 'unknown' });
    expect(localSubmissionEndpoint(undefined, { VITE_HORIZON_URL: SIM })).toEqual({ ok: false, problem: 'unknown' });
    expect(localSubmissionEndpoint('', { VITE_HORIZON_URL: SIM })).toEqual({ ok: false, problem: 'unknown' });
    expect(localSubmissionEndpoint(null, { VITE_HORIZON_URL: 'https://horizon-testnet.stellar.org' })).toEqual({ ok: false, problem: 'unknown' });
  });
});

describe("isTestnetHorizon: exactly Horizon Testnet's own address", () => {
  it.each(['https://horizon-testnet.stellar.org', 'https://horizon-testnet.stellar.org/', 'HTTPS://HORIZON-TESTNET.STELLAR.ORG', 'https://horizon-testnet.stellar.org:443'])('accepts %s', (raw) => {
    expect(isTestnetHorizon(raw)).toBe(true);
  });

  it.each<[unknown]>([
    ['https://horizon.stellar.org'],
    ['http://horizon-testnet.stellar.org'],
    ['https://horizon-testnet.stellar.org.example.org'],
    ['https://example.org/horizon-testnet.stellar.org'],
    ['https://horizon-testnet.stellar.org/accounts'],
    ['https://horizon-testnet.stellar.org:8443'],
    ['https://someone@horizon-testnet.stellar.org'],
    ['https://someone:secret@horizon-testnet.stellar.org'],
    ['https://horizon-testnet.stellar.org/?x=1'],
    ['https://horizon-testnet.stellar.org/#x'],
    ['http://127.0.0.1:24080'],
    ['horizon-testnet.stellar.org'],
    [''],
    [null],
    [undefined],
    [7],
  ])('refuses %s', (raw) => {
    expect(isTestnetHorizon(raw)).toBe(false);
  });
});

describe('testnetSubmissionEndpoint', () => {
  const TESTNET = 'https://horizon-testnet.stellar.org';
  it("is Horizon Testnet's address, as this build writes it, when the server names it and this browser names it or none", () => {
    expect(testnetSubmissionEndpoint(TESTNET, {})).toEqual({ ok: true, url: TESTNET });
    expect(testnetSubmissionEndpoint(`${TESTNET}/`, {})).toEqual({ ok: true, url: TESTNET });
    expect(testnetSubmissionEndpoint(TESTNET, { VITE_HORIZON_URL: `${TESTNET}/` })).toEqual({ ok: true, url: TESTNET });
  });

  it('refuses every other address the server may name, and an answer that names none', () => {
    expect(testnetSubmissionEndpoint('https://horizon.stellar.org', {})).toEqual({ ok: false, problem: 'not_testnet' });
    expect(testnetSubmissionEndpoint('http://127.0.0.1:24080', {})).toEqual({ ok: false, problem: 'not_testnet' });
    expect(testnetSubmissionEndpoint(`${TESTNET}/other`, {})).toEqual({ ok: false, problem: 'not_testnet' });
    expect(testnetSubmissionEndpoint(null, {})).toEqual({ ok: false, problem: 'unknown' });
    expect(testnetSubmissionEndpoint(undefined, { VITE_HORIZON_URL: TESTNET })).toEqual({ ok: false, problem: 'unknown' });
    expect(testnetSubmissionEndpoint('', { VITE_HORIZON_URL: TESTNET })).toEqual({ ok: false, problem: 'unknown' });
  });

  it('refuses when this browser would submit somewhere else', () => {
    expect(testnetSubmissionEndpoint(TESTNET, { VITE_HORIZON_URL: 'http://127.0.0.1:24080' })).toEqual({ ok: false, problem: 'browser_elsewhere' });
    expect(testnetSubmissionEndpoint(TESTNET, { VITE_HORIZON_URL: 'https://horizon.stellar.org' })).toEqual({ ok: false, problem: 'browser_elsewhere' });
  });
});
