// The simulated ledger and its HTTP surface in memory, for node:test and Vitest: no port, no file, no
// other service. The ledger is the simulator's own engine (SimLedger) behind the simulator's own request
// handler (createSimRouter), so what a test sees here is what the rig's simulator answers.
//
// It holds a host with 100 XLM and 250 of the simulator's USDC, a distribution account, the USDC issuer
// (the simulator's fixed one), a market maker and a Friendbot account, at 1 XLM = 0.2 USDC.
// options go to both: now (the clock), demoUsdc, idleCloseMs and schedule (the idle closes; off by default).
import { Readable } from 'node:stream';
import { Asset, Keypair, Networks } from '@stellar/stellar-sdk';
import * as sim from '../sim-horizon.mjs';

export function conversionFixture(options = {}) {
  const base = 'http://127.0.0.1:9';
  const host = Keypair.random();
  const distribution = Keypair.random();
  // options.issuer: another issuer for this ledger's USDC (a server test that stands this engine behind Horizon
  // Testnet's address gives Circle's Testnet issuer). Default: the simulator's fixed one, as in every rig.
  const issuer = options.issuer ?? sim.SIM_USDC_ISSUER;
  const maker = Keypair.random().publicKey();
  const friendbot = Keypair.random();
  const key = 'USDC:' + issuer;
  const asset = new Asset('USDC', issuer);
  const openedAt = new Date((options.now ?? Date.now)()).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const account = (balance, usdc) => ({
    balance: sim.toStroops(balance).toString(),
    sequence: '41',
    ledger: 1,
    modifiedAt: openedAt,
    trustlines:
      usdc == null
        ? {}
        : {
            [key]: { balance: sim.toStroops(usdc).toString(), limit: '10000000000000', ledger: 1 },
          },
  });
  let ledger = new sim.SimLedger(
    {
      version: 1,
      networkPassphrase: Networks.TESTNET,
      // Sim-only key, as in every simulated ledger: it holds nothing on any real network.
      friendbotSecret: friendbot.secret(),
      ledgers: [{ sequence: 1, closedAt: openedAt, successful: 0, failed: 0, operations: 0 }],
      transactions: {},
      accounts: {
        [host.publicKey()]: account('100', '250'),
        [distribution.publicKey()]: account('100'),
        [issuer]: account('100'),
        [maker]: account('10000', '10000'),
        [friendbot.publicKey()]: account('100000'),
      },
      usdc: { code: 'USDC', issuer, marketMaker: maker, usdcPerXlm: '2000000' },
    },
    () => {},
    options
  );
  let router;
  const request = async (path, { method = 'GET', body } = {}) => {
    const url = new URL(path, base);
    if (url.origin !== base) throw new Error('Only the isolated simulation is available');
    router ??= sim.createSimRouter(ledger, 0, options);
    const req = Object.assign(Readable.from(body ? [Buffer.from(String(body))] : []), {
      method,
      headers: { host: url.host },
      socket: {
        destroy() {
          throw new Error('Dropped response');
        },
      },
    });
    let response;
    const res = {
      writeHead(status, headers) {
        this.init = { status, headers };
      },
      end(data) {
        response = new Response(data, this.init);
      },
    };
    await router.route(req, res, url);
    return response;
  };
  const control = async (name, body) => {
    const res = await request(
      '/__sim/' + name,
      body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }
    );
    if (!res.ok) throw new Error('Invalid simulator control ' + name);
    return res.json();
  };
  return {
    base,
    host,
    distribution,
    issuer,
    maker,
    asset,
    key,
    get ledger() {
      return ledger;
    },
    /** The simulator stops and starts again on the same ledger (its newest empty ledger included). */
    restart(newOptions = {}) {
      router?.dispose();
      options = newOptions;
      ledger = new sim.SimLedger(structuredClone(ledger.state), () => {}, { ...options, idle: ledger.idle });
      router = sim.createSimRouter(ledger, 0, options);
    },
    request,
    control,
    dispose: () => router?.dispose(),
  };
}
