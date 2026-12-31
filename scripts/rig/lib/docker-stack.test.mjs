import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_STACK, IMAGE_INPUTS, LEDGER_CHECK_EXEC, TEST_STACK, composeVariables, dockerClockEnv, imageFingerprint, rebuildReason, removeImageIfPresent, stackIdentity, upFailureMessage } from './docker-stack.mjs';

test('with nothing set, the stack keeps the original project, image and ports', () => {
  const id = stackIdentity(DEFAULT_STACK, {});
  assert.deepEqual([id.project, id.image, id.web, id.api, id.mail, id.sim, id.envFile], ['novagift', 'novagift-dev:local', 5182, 4100, 5183, 5184, '.env.docker']);
});

test('the environment gives a second copy its own identity, checked for sanity', () => {
  const id = stackIdentity(DEFAULT_STACK, { COMPOSE_PROJECT_NAME: 'novagift-two', NOVAGIFT_IMAGE: 'novagift-dev:two', NOVAGIFT_WEB_PORT: '6182' });
  assert.deepEqual([id.project, id.image, id.web, id.api], ['novagift-two', 'novagift-dev:two', 6182, 4100]);
  assert.throws(() => stackIdentity(DEFAULT_STACK, { COMPOSE_PROJECT_NAME: 'Bad Name' }), /COMPOSE_PROJECT_NAME/);
  assert.throws(() => stackIdentity(DEFAULT_STACK, { NOVAGIFT_MAIL_PORT: '80' }), /NOVAGIFT_MAIL_PORT/);
});

test('the test stack never uses the original identity, and its env file lives under .rig', () => {
  const id = stackIdentity(TEST_STACK, {});
  assert.notEqual(id.project, DEFAULT_STACK.project);
  assert.notEqual(id.image, DEFAULT_STACK.image);
  assert.ok([id.web, id.api, id.mail, id.sim].every((port) => ![5182, 4100, 5183, 5184].includes(port)));
  assert.match(id.envFile, /\/\.rig\/docker\/novagift-orbit\/stack\.env$/);
});

test('sim points the servers at the simulated Horizon on loopback and the browser at its published port', () => {
  const id = stackIdentity(TEST_STACK, {});
  const sim = composeVariables(id, { sim: true, test: true });
  assert.equal(sim.COMPOSE_PROFILES, 'sim');
  assert.equal(sim.NOVAGIFT_HORIZON_URL, 'http://127.0.0.1:24080');
  assert.equal(sim.NOVAGIFT_BROWSER_HORIZON_URL, 'http://localhost:5284');
  assert.equal(sim.NOVAGIFT_TEST_CLOCK, '1');
  assert.deepEqual([sim.NOVAGIFT_API_WATCH, sim.NOVAGIFT_NO_RELOAD], ['', '1']);
  const testnet = composeVariables(id);
  assert.equal(testnet.COMPOSE_PROFILES, '');
  assert.equal(testnet.NOVAGIFT_HORIZON_URL, undefined);
  assert.equal(testnet.NOVAGIFT_API_WATCH, undefined);
});

test('the sim profile reads the simulator USDC issuer and turns the Soroswap page off; Testnet keeps it on', () => {
  const id = stackIdentity(TEST_STACK);
  const sim = composeVariables(id, { sim: true });
  const testnet = composeVariables(id);
  assert.equal(sim.NOVAGIFT_SIM_ASSETS_URL, 'http://127.0.0.1:24080/__sim/assets');
  assert.equal(sim.NOVAGIFT_SOROSWAP_SWAP, 'false');
  assert.equal(testnet.NOVAGIFT_SIM_ASSETS_URL, undefined);
  assert.equal(testnet.NOVAGIFT_SOROSWAP_SWAP, undefined); // compose default: true
});

test('both Docker profiles show the demo shortcut and short gift expiries, like every rig mode', () => {
  const id = stackIdentity(TEST_STACK);
  assert.equal(composeVariables(id, { sim: true }).NOVAGIFT_DEMO_SHORTCUT, 'true');
  assert.equal(composeVariables(id).NOVAGIFT_DEMO_SHORTCUT, 'true');
});

test('the test identity keeps its own env file however it is selected', () => {
  const testEnv = { COMPOSE_PROJECT_NAME: 'novagift-orbit', NOVAGIFT_IMAGE: 'novagift-dev:orbit', NOVAGIFT_WEB_PORT: '5282' };
  const viaVariables = stackIdentity(DEFAULT_STACK, testEnv);
  const viaFlag = stackIdentity(TEST_STACK, {});
  assert.equal(viaVariables.envFile, viaFlag.envFile);
  assert.ok(viaFlag.envFile.endsWith('/.rig/docker/novagift-orbit/stack.env'), viaFlag.envFile);
  // The original stack and an explicit NOVAGIFT_ENV_FILE are unchanged.
  assert.equal(stackIdentity(DEFAULT_STACK, {}).envFile, '.env.docker');
  assert.equal(stackIdentity(DEFAULT_STACK, { ...testEnv, NOVAGIFT_ENV_FILE: 'custom.env' }).envFile, 'custom.env');
});

test('the image fingerprint follows what the image is built from, and nothing else', () => {
  const root = mkdtempSync(join(tmpdir(), 'fingerprint-'));
  try {
    mkdirSync(join(root, 'docker'));
    mkdirSync(join(root, 'prisma'));
    for (const name of IMAGE_INPUTS) writeFileSync(join(root, name), `content of ${name}`);
    const first = imageFingerprint(root);
    writeFileSync(join(root, 'README.md'), 'docs change');
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'App.tsx'), 'bind-mounted source change');
    assert.equal(imageFingerprint(root), first);
    writeFileSync(join(root, 'package-lock.json'), 'a new dependency');
    assert.notEqual(imageFingerprint(root), first);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the image is rebuilt only when it must be', () => {
  const record = { imageId: 'sha256:a', fingerprint: 'f1' };
  assert.equal(rebuildReason({ imageId: 'sha256:a', record, fingerprint: 'f1' }), null);
  assert.match(rebuildReason({ imageId: null, record, fingerprint: 'f1' }), /does not exist/);
  assert.match(rebuildReason({ imageId: 'sha256:a', record, fingerprint: 'f2' }), /changed/);
  assert.match(rebuildReason({ imageId: 'sha256:a', record, fingerprint: 'f1', force: true }), /--rebuild/);
  // An image this checkout did not record: docker:verify rebuilds it, a person's docker:up reuses it.
  assert.match(rebuildReason({ imageId: 'sha256:b', record, fingerprint: 'f1' }), /no record/);
  assert.equal(rebuildReason({ imageId: 'sha256:b', record: null, fingerprint: 'f1', unrecorded: 'reuse' }), null);
});

test('docker:clock writes the clock file mounted into that stack, and docker:ledger runs the check inside its api container', () => {
  assert.ok(dockerClockEnv(stackIdentity(TEST_STACK, {})).NOVAGIFT_CLOCK_FILE.endsWith('/.rig/docker/novagift-orbit/clock/offset'));
  assert.ok(dockerClockEnv(stackIdentity(DEFAULT_STACK, {})).NOVAGIFT_CLOCK_FILE.endsWith('/.rig/docker/novagift/clock/offset'));
  assert.equal(dockerClockEnv(stackIdentity(TEST_STACK, {})).NOVAGIFT_TEST_CLOCK, '1');
  // The same directory compose mounts at /clock.
  const id = stackIdentity(TEST_STACK, {});
  assert.equal(composeVariables(id, { sim: true }).NOVAGIFT_CLOCK, id.clockDir);
  assert.deepEqual([...LEDGER_CHECK_EXEC], ['exec', '-T', 'api', 'node', 'scripts/rig/ledger-check.mjs', '--db-host', 'db']);
});

test('removing the replaced image: done once, nothing to do when it is already gone, kept when Docker refuses', () => {
  const runner = (answers) => {
    const calls = [];
    const fn = (cmd, args) => {
      calls.push(args.slice(0, 2).join(' '));
      return answers[args[1]];
    };
    return { fn, calls };
  };
  const present = runner({ inspect: { status: 0 }, rm: { status: 0, stderr: '' } });
  assert.equal(removeImageIfPresent('sha256:old', present.fn), 'removed');
  assert.deepEqual(present.calls, ['image inspect', 'image rm']);
  // Already removed before docker:verify got to it: no rm, no error line.
  const gone = runner({ inspect: { status: 1 } });
  assert.equal(removeImageIfPresent('sha256:old', gone.fn), 'gone');
  assert.deepEqual(gone.calls, ['image inspect']);
  // Gone between the two calls.
  assert.equal(removeImageIfPresent('sha256:old', runner({ inspect: { status: 0 }, rm: { status: 1, stderr: 'Error response from daemon: No such image: sha256:old' } }).fn), 'gone');
  // In use: kept, with Docker's reason.
  assert.deepEqual(
    removeImageIfPresent('sha256:old', runner({ inspect: { status: 0 }, rm: { status: 1, stderr: 'conflict: unable to remove repository reference (must force)' } }).fn),
    { kept: 'conflict: unable to remove repository reference (must force)' },
  );
});

test('when the stack does not come up, it says which service and why, from the health checks', () => {
  const id = stackIdentity(TEST_STACK, {});
  const health = {
    'novagift-orbit-web-1': { Status: 'starting', FailingStreak: 0, Log: [{ ExitCode: 1, Output: 'web not ready: 1 of 261 modules failed (/src/App.tsx 500)\n' }] },
    'novagift-orbit-api-1': { Status: 'healthy', Log: [{ ExitCode: 0, Output: '' }] },
  };
  const runner = (cmd, args) => {
    if (args[0] === 'ps') {
      return { status: 0, stdout: ['novagift-orbit-web-1|web|running|Up 10 minutes (health: starting)', 'novagift-orbit-api-1|api|running|Up 10 minutes (healthy)', 'novagift-orbit-worker-1|worker|exited|Exited (1) 2 minutes ago', 'novagift-orbit-gateway-1|gateway|created|Created'].join('\n') + '\n' };
    }
    if (args[0] === 'inspect') return { status: 0, stdout: JSON.stringify(health[args.at(-1)] ?? null) + '\n' };
    return { status: 1, stdout: '' };
  };
  const message = upFailureMessage(id, runner);
  assert.match(message, /web is not healthy yet: web not ready: 1 of 261 modules failed \(\/src\/App\.tsx 500\)/);
  assert.match(message, /worker stopped: Exited \(1\)/);
  assert.match(message, /gateway was never started/);
  assert.doesNotMatch(message, /api is not healthy/);
  assert.match(message, /docker compose -p novagift-orbit logs web worker/, 'it names the logs that hold the reason');
});
