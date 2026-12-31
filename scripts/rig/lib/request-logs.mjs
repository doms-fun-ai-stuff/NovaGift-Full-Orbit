// No log of the Docker stack may hold a ticket code, Claim Pass token or wallet address taken
// from a request. The API redacts its own request log (server/src/lib/log.ts); the gateway's
// nginx used to write every request line in full. This check sends made-up values through the
// gateway the ways a guest's browser does, then searches every container's log for them, and
// for every ticket code the run created. Nothing it finds is printed: only which kind and where.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { StrKey } from '@stellar/stellar-sdk';

export const STACK_SERVICES = Object.freeze(['gateway', 'api', 'web', 'worker', 'scheduler', 'mail', 'sim']);
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Made-up values shaped like the real ones (a 12-character code so it cannot occur by chance). */
export function probeValues(random = randomBytes) {
  const code = 'NG' + [...random(10)].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
  return { code, token: random(32).toString('hex'), wallet: StrKey.encodeEd25519PublicKey(random(32)) };
}

/** The requests a guest's browser makes with a ticket or a Claim Pass, as gateway paths. */
export const probePaths = ({ code, token, wallet }) => [
  `/api/qr/${code}`,
  `/api/qr/payout-options?address=${wallet}&code=${code}&amountAtomic=30000000`,
  `/qr-claim?code=${code}`,
  `/claim-pass/${token}`,
  `/api/qr/passes/${token}`,
];

/** Which of the named values each log holds: [{ service, kinds }] for the logs that hold any. */
export function leaksIn(logs, values) {
  return Object.entries(logs)
    .map(([service, text]) => ({ service, kinds: [...new Set(values.filter(([value]) => value && text.includes(value)).map(([, kind]) => kind))] }))
    .filter((leak) => leak.kinds.length);
}

const dockerLogs = (container) => {
  const result = spawnSync('docker', ['logs', container], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return result.status === 0 ? `${result.stdout}${result.stderr}` : null;
};

/** Every ticket code in the stack's database, read inside its api container (never printed). */
function ticketCodes(project) {
  const script = "const{PrismaClient}=require('@prisma/client');const p=new PrismaClient({log:[]});p.qrCode.findMany({select:{code:true}}).then((r)=>{process.stdout.write(JSON.stringify(r.map((x)=>x.code)));return p.$disconnect();}).catch(()=>process.exit(3));";
  const result = spawnSync('docker', ['exec', `${project}-api-1`, 'node', '-e', script], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  try {
    return result.status === 0 ? JSON.parse(result.stdout) : null;
  } catch {
    return null;
  }
}

/**
 * Sends the probe requests through the gateway at `webUrl`, then searches the logs of the
 * project's containers. Resolves { ok, lines }: lines are safe to print.
 */
export async function requestLogCheck({ project, webUrl, services = STACK_SERVICES, fetchImpl = fetch }) {
  const values = probeValues();
  for (const path of probePaths(values)) {
    try {
      await (await fetchImpl(webUrl + path, { signal: AbortSignal.timeout(15_000) })).arrayBuffer();
    } catch {
      // The answer does not matter; what the containers logged does.
    }
  }
  await new Promise((done) => setTimeout(done, 1500)); // log lines reach docker logs a moment later
  const logs = {};
  const lines = [];
  for (const service of services) {
    const text = dockerLogs(`${project}-${service}-1`);
    if (text === null) lines.push(`${service}: docker logs failed`);
    else logs[service] = text;
  }
  const codes = ticketCodes(project);
  const named = [[values.code, 'the test ticket code'], [values.token, 'the test Claim Pass token'], [values.wallet, 'the test wallet address'], ...(codes ?? []).map((c) => [c, 'a ticket code from this run'])];
  const leaks = leaksIn(logs, named);
  for (const { service, kinds } of leaks) lines.push(`${service} log holds ${kinds.join(', ')}`);
  if (codes === null) lines.push('could not read the ticket codes of this run from the database');
  // The gateway still records each request, its path shape and status, so the log stays useful.
  const gateway = logs.gateway ?? '';
  const shaped = ['GET /api/qr/:param ', 'GET /api/qr/payout-options?... ', 'GET /claim-pass/:param '].filter((line) => !gateway.includes(line));
  if (shaped.length) lines.push(`gateway log lacks the redacted request lines ${shaped.map((l) => `"${l.trim()}"`).join(', ')}`);
  const ok = lines.length === 0;
  const summary = ok
    ? `Request logs: no container logged a ticket code, Claim Pass token or wallet address (checked ${Object.keys(logs).length} logs, ${codes.length} ticket codes of this run and 3 test values)`
    : `Request logs: ${lines.join('; ')}`;
  return { ok, summary, lines };
}
