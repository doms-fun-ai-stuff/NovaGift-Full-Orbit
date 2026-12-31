import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROOT, loopbackUrl, rigNames, rigPorts, studioUsdcSwitches } from '../rig/lib/config.mjs';
import { conversionFixture } from '../rig/lib/conversion-fixture.mjs';
import { composeEnv } from '../rig/lib/envfile.mjs';
import { relayFromEnv } from '../rig/mail-sink.mjs';
import { demo } from './demo.mjs';

const offset = 617;
const ports = rigPorts(offset);
const web = loopbackUrl(ports.web);
const horizon = loopbackUrl(ports.sim);

function copy(t) {
  // The simulator as the rig runs it: empty ledgers close on their own (here on a schedule that never fires).
  const sim = conversionFixture({ demoUsdc: true, idleCloseMs: 5000, schedule: () => () => {} });
  t.after(sim.dispose);
  sim.ledger.setMarket({ strictReceiveRate: { usdc: '1', xlm: '2' }, depth: '0' });
  const output = [];
  const requests = [];
  const calls = [];
  const api = { network: 'simulated', studioUsdcFunding: true, usdcPayouts: true };
  const run = {
    root: ROOT,
    mode: 'sim',
    offset,
    manager: 'tmux',
    session: rigNames('sim', offset).tmuxSession,
  };
  const launch = (env) => {
    calls.push(env);
    // What the launcher writes into the copy's settings file for that shell (config.mjs reads its switches).
    return { settings: composeEnv('sim', offset, {}, { studioUsdc: studioUsdcSwitches(env) }), run };
  };
  const request = async (url, init) => {
    requests.push([url, init.method ?? 'GET']);
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal);
    if (url === web + '/api/qr/settings') return Response.json(api);
    if (url === web + '/src/lib/wallet/devWalletPrompt.ts')
      return new Response('import.meta.env = {"VITE_DEV_WALLET_PROMPT": "true"};');
    assert.equal(new URL(url).origin, horizon);
    return sim.request(new URL(url).pathname, init);
  };
  const start = (env = {}, args = [], overrides = {}) =>
    demo(
      args,
      { RIG_PORT_OFFSET: String(offset), ...env },
      {
        launch,
        verifyOffset: async () => {},
        request,
        print: (line) => output.push(line),
        ...overrides,
      }
    );
  return { sim, api, output, requests, calls, run, start, request };
}

test('starts only the selected simulation, checks both identities before setting the demo market and prints its stop command', async (t) => {
  const c = copy(t);
  await c.start({ RIG_MODE: 'sim', EXTRA: 'private-marker' });
  assert.equal(c.calls.length, 1);
  assert.equal(c.calls[0].RIG_STUDIO_USDC_FUNDING, '1');
  assert.equal(c.calls[0].RIG_STUDIO_USDC_DEMO, '1');
  // The prompt comes with the walkthrough switch; the app's own name in a shell switches nothing, so it is not sent.
  assert.equal('VITE_DEV_WALLET_PROMPT' in c.calls[0], false);
  assert.equal(composeEnv('sim', offset, {}, { studioUsdc: studioUsdcSwitches(c.calls[0]) }).VITE_DEV_WALLET_PROMPT, 'true');
  assert.deepEqual(c.requests, [
    [horizon + '/health', 'GET'],
    [horizon + '/__sim/assets', 'GET'],
    [web + '/api/qr/settings', 'GET'],
    [web + '/src/lib/wallet/devWalletPrompt.ts', 'GET'],
    [horizon + '/__sim/market', 'POST'],
  ]);
  const market = c.sim.ledger.market();
  assert.equal(market.usdcPerXlm, '0.2000000');
  assert.ok(!market.strictReceiveRate && market.depth !== '0.0000000');
  const text = c.output.join('\n');
  assert.ok(text.includes(web + '/studio/projects'));
  for (const part of [
    'simulated',
    '250',
    'Convert in my wallet',
    'Fund event',
    'RIG_PORT_OFFSET=617 npm run rig:down -- --mode sim',
  ])
    assert.ok(text.includes(part));
  assert.ok(!text.includes('private-marker'));
  assert.equal((await c.sim.control('path-requests')).counts['strict-receive'], 0);
});

test('rejects non-local modes, overrides and invalid offsets before starting anything', async (t) => {
  const c = copy(t);
  for (const env of [
    { RIG_MODE: 'other' },
    { NODE_ENV: 'production' },
    { RIG_PUBLIC_ORIGIN: 'external' },
    { HORIZON_URL: 'external' },
    { VITE_FRIENDBOT_URL: 'external' },
    { RIG_REAL_WALLET: '1' },
    { RIG_REAL_MAIL: '1' },
    { RIG_PORT_OFFSET: '-1' },
    { RIG_PORT_OFFSET: '20001' },
    { MAIL_RELAY_API_KEY: 'synthetic' },
    { VITE_NETWORK: 'other' },
    { STELLAR_NETWORK: 'other' },
  ])
    await assert.rejects(c.start(env));
  for (const args of [['--mode', 'other'], ['--real-wallet'], ['--real-mail'], ['--unknown']])
    await assert.rejects(c.start({}, args));
  assert.equal(c.calls.length, 0);
  assert.equal(c.requests.length, 0);
});

test('a pre-existing tmux environment cannot turn on a mail relay for the demo', () => {
  const settings = relayFromEnv({
    RIG_MODE: 'sim',
    SIM_DEMO_USDC: '1',
    MAIL_RELAY_API_KEY: 'synthetic',
  });
  assert.equal(Boolean(settings.apiKey), false);
});

test('wrong copy, unpublished flag, wrong issuer or an invalid simulator response cannot change the market', async (t) => {
  for (const problem of [
    'copy',
    'flag',
    'payouts',
    'network',
    'issuer',
    'identity',
    'grant',
    'market',
    'offline',
  ]) {
    const c = copy(t);
    if (problem === 'copy') c.run.offset++;
    if (problem === 'flag') c.api.studioUsdcFunding = 'true';
    if (problem === 'payouts') c.api.usdcPayouts = false; // the copy was launched with guests offered USDC
    if (problem === 'network') c.api.network = 'other';
    const request = async (url, init) => {
      const r = await c.request(url, init);
      if (problem === 'market' && url.endsWith('/__sim/assets')) {
        const assets = await r.json();
        delete assets.market;
        return Response.json(assets);
      }
      if (!url.endsWith('/health')) return r;
      if (problem === 'offline') throw new Error('private-marker');
      const body = await r.json();
      if (problem === 'issuer') body.usdcIssuer = c.sim.maker;
      if (problem === 'identity') body.role = 'other';
      if (problem === 'grant') delete body.simulatedFriendbotUsdc;
      return Response.json(body);
    };
    await assert.rejects(
      c.start({}, [], { request }),
      (e) => !e.message.includes('private-marker')
    );
    assert.ok(!c.requests.some(([, method]) => method === 'POST'));
    assert.ok(!c.output.join(' ').includes('/studio/projects'));
  }
});

test('walkthrough persists its quote lifetime for tmux and states it to the organizer', async (t) => {
  for (const value of [undefined, '65']) {
    const c = copy(t);
    await c.start(value ? { STUDIO_USDC_QUOTE_SECONDS: value } : {});
    assert.equal(c.calls[0].STUDIO_USDC_QUOTE_SECONDS, value ?? '90');
    assert.ok(c.output.some((line) => line.includes((value ?? '90') + ' seconds')));
  }
});

test('the walkthrough offers guests USDC as every copy does; launched with RIG_USDC_PAYOUTS=0 it expects a server that does not', async (t) => {
  const usual = copy(t);
  await usual.start();
  assert.ok(usual.output.join(' ').includes('/studio/projects'));
  const xlmOnly = copy(t);
  xlmOnly.api.usdcPayouts = false;
  await xlmOnly.start({ RIG_USDC_PAYOUTS: '0' });
  assert.ok(xlmOnly.output.join(' ').includes('/studio/projects'));
});

test('walkthrough refuses offset zero and a foreign listener before launch', async (t) => {
  const c = copy(t);
  const busy = async () => {
    throw new Error('foreign listener');
  };
  await assert.rejects(c.start({ RIG_PORT_OFFSET: '0' }));
  await assert.rejects(c.start({}, [], { verifyOffset: busy }), /foreign listener/);
  assert.equal(c.calls.length, 0);
  assert.equal(c.requests.length, 0);
});

test('a served wallet module with the prompt off fails before changing the market', async (t) => {
  const c = copy(t);
  await assert.rejects(
    c.start({}, [], {
      request: (url, init) =>
        url.endsWith('/devWalletPrompt.ts')
          ? new Response('import.meta.env = {"VITE_DEV_WALLET_PROMPT": "false"};')
          : c.request(url, init),
    }),
    /prompt/
  );
  assert.ok(!c.requests.some(([, method]) => method === 'POST'));
});
test('walkthrough refuses a quote lifetime under 10 seconds, or over 300, before anything starts', async (t) => {
  // Under 10 seconds a quote is over before a person can approve it (the launcher's own limits, config.mjs).
  for (const value of ['1', '4', '9', '0', '301', '09', '1e2', ' 30', '']) {
    const c = copy(t);
    await assert.rejects(c.start({ STUDIO_USDC_QUOTE_SECONDS: value }), /quote lifetime of 10 to 300 seconds/, JSON.stringify(value));
    assert.equal(c.calls.length, 0, 'nothing was launched for ' + JSON.stringify(value));
    assert.equal(c.requests.length, 0);
  }
  for (const value of ['10', '300']) {
    const c = copy(t);
    await c.start({ STUDIO_USDC_QUOTE_SECONDS: value });
    assert.equal(c.calls[0].STUDIO_USDC_QUOTE_SECONDS, value);
  }
});
