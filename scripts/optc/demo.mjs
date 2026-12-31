#!/usr/bin/env node
// One local Studio walkthrough. The normal rig owns all processes and their shutdown.
import { refuseOnMac } from '../rig/lib/needs-linux.mjs'; // first: on Windows itself it says so and ends
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { StrKey } from '@stellar/stellar-sdk';
import {
  QUOTE_SECONDS,
  ROOT,
  TESTNET_PASSPHRASE,
  loopbackUrl,
  portOffset,
  rigNames,
  rigPorts,
} from '../rig/lib/config.mjs';
import { imagePresent } from '../rig/lib/docker.mjs';
import { loadRigEnv } from '../rig/lib/envfile.mjs';
import { readRunState } from '../rig/lib/runstate.mjs';
import { check, cli, EvidenceError, reasonOf } from './common.mjs';
import { verifyOffset as verifyCopy } from './ownership.mjs';
import { checkSettings } from './rig.mjs';

function startCopy(env, offset) {
  check(imagePresent(), 'The offline demo needs the rig Postgres image already installed.');
  // Never forward child output. A failed migration or launcher may include private settings.
  const result = spawnSync(process.execPath, ['scripts/rig/up.mjs', '--mode', 'sim', '--tmux'], {
    cwd: ROOT,
    env,
    stdio: 'ignore',
  });
  check(
    !result.error && result.status === 0,
    'The simulation did not start. Check the offset and run the rig doctor.'
  );
  return { settings: loadRigEnv('sim', offset), run: readRunState('sim', offset) };
}

function localOnly(args, env) {
  check(
    args.length === 0,
    'This walkthrough takes no arguments. Select a local copy with RIG_PORT_OFFSET.'
  );
  check(
    (!env.RIG_MODE || env.RIG_MODE === 'sim') &&
      env.NODE_ENV !== 'production' &&
      !env.RIG_REAL_WALLET &&
      !env.RIG_REAL_MAIL &&
      !env.RIG_PUBLIC_ORIGIN &&
      !env.VITE_PUBLIC_ORIGIN &&
      !env.MAIL_RELAY_API_KEY &&
      !env.STELLAR_NETWORK &&
      !env.VITE_NETWORK &&
      (!env.DOCKER_HOST || env.DOCKER_HOST.startsWith('unix://')),
    'Only the local simulation with a dev wallet and captured mail is permitted.'
  );
  const offset = portOffset(env);
  check(offset > 0, 'Specify an assigned nonzero simulation offset.');
  const ports = rigPorts(offset);
  const horizon = loopbackUrl(ports.sim);
  const web = loopbackUrl(ports.web);
  const expected = {
    HORIZON_URL: horizon,
    VITE_HORIZON_URL: horizon,
    RIG_HORIZON_URL: horizon,
    SIM_ASSETS_URL: horizon + '/__sim/assets',
    VITE_FRIENDBOT_URL: horizon + '/friendbot',
    FRIENDBOT_URL: horizon + '/friendbot',
    RESEND_BASE_URL: loopbackUrl(ports.mail),
    SOROBAN_RPC_URL: horizon,
    VITE_SOROBAN_RPC_URL: horizon,
    REFLECTOR_URL: horizon,
    NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
    VITE_NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
    RIG_WEB_URL: web,
    RIG_MAIL_URL: loopbackUrl(ports.mail),
    VITE_DEV_WALLET: 'true',
    VITE_API_BASE: web,
    VITE_API_URL: web,
    API_PROXY_TARGET: loopbackUrl(ports.api),
  };
  check(
    Object.entries(expected).every(([name, value]) => !env[name] || env[name] === value),
    'Remove conflicting network or wallet overrides before starting the demo.'
  );
  return { offset, web, horizon };
}

export async function demo(
  args,
  env,
  { launch = startCopy, request = fetch, print = console.log, verifyOffset = verifyCopy } = {}
) {
  const { offset, web, horizon } = localOnly(args, env);
  const quoteSeconds = env.STUDIO_USDC_QUOTE_SECONDS ?? '90';
  // The rig's own limits (config.mjs): under 10 seconds a quote is over before a person can approve it.
  check(
    /^[1-9]\d{1,2}$/.test(quoteSeconds) &&
      Number(quoteSeconds) >= QUOTE_SECONDS.least &&
      Number(quoteSeconds) <= QUOTE_SECONDS.most,
    `Use a quote lifetime of ${QUOTE_SECONDS.least} to ${QUOTE_SECONDS.most} seconds.`
  );
  await verifyOffset(offset, false);
  const stop = `RIG_PORT_OFFSET=${offset} npm run rig:down -- --mode sim`;
  const { settings, run } = launch(
    {
      ...env,
      RIG_PORT_OFFSET: String(offset),
      RIG_MODE: 'sim',
      RIG_STUDIO_USDC_FUNDING: '1',
      RIG_STUDIO_USDC_DEMO: '1',
      STUDIO_USDC_QUOTE_SECONDS: quoteSeconds,
    },
    offset
  );

  const json = async (url, init) => {
    const res = await request(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    check(res.ok, 'A local demo check failed.');
    return res.json();
  };
  try {
    checkSettings(settings, offset, run);
    await verifyOffset(offset, true);
    check(
      run.manager === 'tmux' &&
        run.session === rigNames('sim', offset).tmuxSession &&
        settings.VITE_DEV_WALLET_PROMPT === 'true' &&
        settings.STUDIO_USDC_QUOTE_SECONDS === quoteSeconds &&
        settings.VITE_FRIENDBOT_URL === horizon + '/friendbot' &&
        settings.SIM_DEMO_USDC === '1' &&
        settings.STUDIO_USDC_FUNDING === 'true',
      'The selected rig is missing its simulated wallet settings.'
    );
    const health = await json(horizon + '/health');
    check(
      health?.ok === true &&
        health.role === 'sim-horizon' &&
        health.networkPassphrase === TESTNET_PASSPHRASE &&
        health.simulatedFriendbotUsdc === '250' &&
        health.idleCloseMs > 0 &&
        StrKey.isValidEd25519PublicKey(health.usdcIssuer),
      'The simulator did not confirm the walkthrough settings.'
    );
    const assets = await json(horizon + '/__sim/assets');
    check(
      assets?.simulated === true &&
        assets.usdc?.code === 'USDC' &&
        assets.usdc.issuer === health.usdcIssuer &&
        StrKey.isValidEd25519PublicKey(assets.market?.marketMaker) &&
        assets.market.marketMaker !== health.usdcIssuer,
      'The simulated issuer or market does not match.'
    );
    const api = await json(web + '/api/qr/settings');
    check(
      api?.network === 'simulated' &&
        api.studioUsdcFunding === true &&
        api.usdcPayouts === (settings.USDC_PAYOUTS === 'true'),
      'The local Studio API did not publish USDC funding and the payouts this copy was launched with.'
    );
    const prompt = await request(web + '/src/lib/wallet/devWalletPrompt.ts', {
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    check(
      prompt.ok && /"VITE_DEV_WALLET_PROMPT"\s*:\s*"true"/.test(await prompt.text()),
      'The served dev wallet module does not have its approval prompt enabled.'
    );
    // A previous test may have removed all liquidity or set a different strict-receive ratio.
    const { market } = await json(horizon + '/__sim/market', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usdcPerXlm: '0.2', depth: '1000000' }),
    });
    check(
      market?.usdcPerXlm === '0.2000000' &&
        !market.strictReceiveRate &&
        market.depth === '1000000.0000000' &&
        market.marketMaker === assets.market.marketMaker,
      'The simulator did not confirm the demo market.'
    );
  } catch (error) {
    throw new EvidenceError(
      `${reasonOf(error, 'Could not verify the local simulation.')} Stop this copy with ${stop}`
    );
  }

  print(`Open ${web}/studio/projects in a fresh private window for a new simulated dev wallet.`);
  print('1. Connect the dev wallet. It starts with simulated XLM and 250 simulated USDC.');
  print(
    `2. Create a QR event and choose USDC on Stellar. Quotes at 0.2 USDC per XLM last ${quoteSeconds} seconds.`
  );
  print(
    '3. Choose “Convert in my wallet” and approve or decline the simulated prompt. You can finish later.'
  );
  print(
    '4. Choose “Fund event” to approve the separate payment. Once the deposit is verified, you can activate.'
  );
  print(`Stop this simulation with ${stop}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  refuseOnMac('demo:usdc');
  await cli(() => demo(process.argv.slice(2), process.env));
}