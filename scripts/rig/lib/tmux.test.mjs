// The rig's tmux session carries a tag of the run that started it, so that tooling can tell this run's
// session from another one of the same name (sessionMatches), and its checkout's mark. killSession stops
// only a session that carries this checkout's mark, and, for a recorded run, that run's tag.
import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { after, test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, rigNames } from './config.mjs';
import * as rigTmux from './tmux.mjs';
import { killSession, sessionExists, startSession } from './tmux.mjs';

const offset = 713;
const { container, tmuxSession: session } = rigNames('sim', offset);
const launch = () => startSession(session, { container, mode: 'sim', offset, rows: [{ name: 'api' }] });
const checkout = createHash('sha256').update(realpathSync(ROOT)).digest('hex');
const anothers = (name, at = offset) => 'The tmux session ' + name + ' at RIG_PORT_OFFSET=' + at + ' belongs to another checkout (its checkout tag differs from this one\'s). Nothing was touched; choose another RIG_PORT_OFFSET.';

// tmux 3.4 as it answers, including what the commands before a failing one in a ';' chain have done.
function fakeTmux(t, initial = {}) {
  const state = { live: false, kept: [], kills: [], ...initial };
  const spawn = t.mock.method(childProcess, 'spawnSync', (cmd, args) => {
    assert.equal(cmd, 'tmux');
    let stdout = '';
    const fail = (why) => ({ status: 1, stdout, stderr: why + '\n' });
    while (args.length) {
      const end = args.indexOf(';');
      const [action, ...opts] = args.slice(0, end < 0 ? args.length : end);
      args = end < 0 ? [] : args.slice(end + 1);
      const value = (flag) => opts[opts.indexOf(flag) + 1];
      const target = value('-t');
      if (action === 'has-session') {
        assert.equal(target, '=' + session);
        if (state.silent) return fail(state.silent);
        if (!state.live) return fail('no such session: ' + target);
      } else if (action === 'new-session') {
        assert.equal(value('-s'), session);
        if (state.race) return fail('duplicate session: ' + session);
        state.live = true;
        if (opts.includes('-P') && value('-F') === '#{session_id}') stdout += '$42\n';
      } else if (action === 'new-window') {
        assert.equal(target, '=' + session + ':');
        if (state.failWindow) return fail('cannot create window');
      } else if (action === 'set-option' && opts.includes('-p')) {
        assert.deepEqual(opts.slice(-2), ['remain-on-exit', 'on']);
        state.kept.push(target);
      } else if (action === 'set-option' || action === 'show-options') {
        // A session's option is reached through a window target; the session target alone is refused (tmux 3.4).
        if (target !== '=' + session + ':') return fail('no such session: ' + target);
        const option = opts.find((opt) => opt.startsWith('@'));
        const slot = { '@novagift_run': 'tag', '@novagift_checkout': 'checkout' }[option];
        assert.ok(slot, 'an option of the rig: ' + option);
        if (action === 'set-option') {
          if (state.failTag) return fail('cannot set tag');
          state[slot] = opts.at(-1);
        } else {
          assert.ok(opts.includes('-v'));
          if (state[slot] === undefined) return fail('invalid option: ' + option);
          stdout += state[slot] + '\n';
        }
      } else if (action === 'list-sessions') {
        assert.equal(value('-F'), '#{session_id} #{@novagift_checkout} #{@novagift_run} #{session_name}');
        if (state.listingSays) return fail(state.listingSays);
        // Another session, with a space in its name and this one's after it, is there as well.
        stdout += '$3   not ' + session + '\n';
        if (state.live && !state.unlisted) stdout += '$42 ' + (state.checkout ?? '') + ' ' + (state.tag ?? '') + ' ' + session + '\n';
      } else if (action === 'kill-session') {
        state.kills.push(target);
        if (state.killSays !== undefined) return fail(state.killSays);
        if (state.failKill) throw new Error('cleanup failed');
        if (target !== '$42' && target !== '=' + session) return fail('no such session: ' + target);
        state.live = false;
      } else if (action === 'list-panes') {
        stdout += '4242\n';
      } else assert.fail('Unexpected tmux command ' + action);
    }
    return { status: 0, stdout, stderr: '' };
  });
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  return state;
}

test('a new session is tagged with its run, keeps its panes, and killSession stops it', (t) => {
  const tmux = fakeTmux(t);
  const instance = launch();
  assert.match(instance, /^[0-9a-f-]{36}$/);
  assert.equal(tmux.tag, instance);
  assert.equal(tmux.checkout, checkout, 'and with its checkout');
  assert.equal(rigTmux.foreignSessionProblem(session, offset), null);
  assert.deepEqual(tmux.kept, ['=' + session + ':db', '=' + session + ':api']);
  assert.equal(rigTmux.sessionMatches(session, instance), true);
  assert.equal(rigTmux.sessionMatches(session, 'another-run'), false);
  assert.equal(rigTmux.sessionMatches(session, undefined), false);
  assert.equal(rigTmux.panePid(session, 'api'), 4242);
  assert.equal(killSession(session), true);
  assert.deepEqual(tmux.kills, ['$42'], 'by its id');
  assert.equal(killSession(session), false, 'nothing left to stop');
  assert.notEqual(launch(), instance, 'each run has its own tag');
});

test('a session without a checkout\'s mark, tagged with a run or not, is not known to be this checkout\'s: it is not stopped, and nothing is started under its name', (t) => {
  for (const tags of [{}, { tag: 'a-run' }]) {
    const tmux = fakeTmux(t, { live: true, ...tags });
    assert.equal(rigTmux.sessionMatches(session, 'any-run'), false);
    assert.equal(rigTmux.sessionMatches(session, undefined), false);
    assert.equal(rigTmux.foreignSessionProblem(session, offset), null, 'nor to be another\'s');
    assert.throws(launch, /already exists\. Run npm run rig:down first/);
    for (const instance of [undefined, 'a-run']) assert.throws(() => killSession(session, offset, { instance }), /carries no checkout tag.*It was not stopped\. Look at it with tmux attach/);
    assert.deepEqual([tmux.live, tmux.kills], [true, []]);
    t.mock.restoreAll();
  }
});

test('a session tagged by another checkout is that checkout\'s: it is not stopped, and no run is started under its name', (t) => {
  for (const mark of ['0'.repeat(64), 'anything-else']) {
    const tmux = fakeTmux(t, { live: true, tag: 'its-run', checkout: mark });
    const line = anothers(session);
    assert.equal(rigTmux.foreignSessionProblem(session, offset), line);
    assert.throws(() => killSession(session, offset), (error) => error.message === line);
    assert.throws(launch, (error) => error.message === line);
    assert.ok(!line.includes(mark));
    assert.deepEqual([tmux.live, tmux.kills], [true, []]);
    t.mock.restoreAll();
  }
});

test('a session with this checkout\'s mark is stopped, and for a recorded run only when it is that run\'s', (t) => {
  const tmux = fakeTmux(t, { live: true, tag: 'a-run', checkout });
  assert.equal(rigTmux.foreignSessionProblem(session, offset), null);
  assert.throws(launch, /already exists\. Run npm run rig:down first/);
  assert.throws(() => killSession(session, offset, { instance: 'another-run' }), /is not the run that this copy recorded/);
  assert.deepEqual([tmux.live, tmux.kills], [true, []]);
  assert.equal(killSession(session, offset, { instance: 'a-run' }), true);
  assert.equal(tmux.live, false);
  tmux.live = true;
  assert.equal(killSession(session, offset), true, 'without a record the mark and the name are the proof');
});

test('an order to stop that fails is no stop: only words that say the session is gone mean that it is', (t) => {
  const tmux = fakeTmux(t, { live: true, tag: 'a-run', checkout, killSays: '' });
  assert.throws(() => killSession(session, offset), /tmux did not say that it stopped the session .*it ended with 1 and said nothing/);
  tmux.killSays = 'permission denied';
  assert.throws(() => killSession(session, offset), /tmux did not say that it stopped the session .*permission denied/);
  tmux.killSays = "can't find session: $42";
  assert.equal(killSession(session, offset), false, 'it ended by itself meanwhile');
});

test('a tmux that gives no answer is not one that has no such session', (t) => {
  const tmux = fakeTmux(t, { live: true, checkout, silent: 'error connecting to /tmp/tmux-0/default (Permission denied)' });
  assert.throws(() => killSession(session, offset), /tmux could not be asked about the session .*Permission denied.*It was not stopped/);
  assert.deepEqual(tmux.kills, []);
  Object.assign(tmux, { silent: undefined, listingSays: 'lost server' });
  assert.throws(() => killSession(session, offset), /tmux could not be asked about the session .*lost server.*It was not stopped/, 'nor is one that is there and is not listed');
  Object.assign(tmux, { listingSays: undefined, unlisted: true });
  assert.throws(() => killSession(session, offset), /has a session .* and does not list it.*It was not stopped/);
  assert.deepEqual(tmux.kills, []);
  for (const words of ["can't find session: " + session, 'no server running on /tmp/tmux-0/default', 'error connecting to /tmp/tmux-0/default (No such file or directory)']) {
    tmux.silent = words;
    assert.equal(killSession(session, offset), false, words);
  }
});

test('a tag that cannot be written, or a window that cannot open, removes only the session this call created', (t) => {
  const tmux = fakeTmux(t, { failTag: true });
  assert.throws(launch, /cannot set tag/);
  assert.equal(tmux.live, false);
  tmux.failTag = false;
  tmux.failWindow = true;
  assert.throws(launch, /cannot create window/);
  assert.equal(tmux.live, false);
  assert.deepEqual(tmux.kills, ['$42', '$42'], 'by the id tmux gave it, never by the name');
});

test('a failing clean-up does not hide why the start failed', (t) => {
  fakeTmux(t, { failTag: true, failKill: true });
  assert.throws(launch, /cannot set tag/);
});

test('losing the race for the session name stops nobody\'s session', (t) => {
  const tmux = fakeTmux(t, { race: true });
  assert.throws(launch, /duplicate session/);
  assert.deepEqual(tmux.kills, []);
});

// ---------------------------------------------------------------- with tmux itself

// Only when it is asked for by name, and then with a server of its own: a person's tmux may hold running copies of the rig.
// tmux finds its server by TMUX_TMPDIR (and, inside a session, by TMUX), so nothing below can see or end another session.
const asked = process.env.RIG_TEST_REAL_TMUX === '1';
if (asked) {
  process.env.TMUX_TMPDIR = mkdtempSync(join(tmpdir(), 'rig-tmux-'));
  for (const name of ['TMUX', 'TMUX_PANE']) delete process.env[name];
  after(() => rmSync(process.env.TMUX_TMPDIR, { recursive: true, force: true }));
}
const notHere = () => (rigTmux.tmuxAvailable() ? false : 'tmux is not installed');
const realTmux = (...args) => spawnSync('tmux', args, { encoding: 'utf8' });

test('with tmux itself: the tag is written and read back in the form this tmux accepts', { skip: asked ? notHere() : 'it starts a real tmux: RIG_TEST_REAL_TMUX=1 runs it' }, (t) => {
  const name = 'ng-rig-tag-' + randomBytes(4).toString('hex');
  const untagged = name + '-base';
  t.after(() => {
    for (const leftover of [name, untagged]) if (sessionExists(leftover)) realTmux('kill-session', '-t', '=' + leftover);
  });
  // No rig process: only the db window, whose command (the logs of a container that does not exist) ends at once.
  const instance = startSession(name, { container: 'ng-rig-tag-no-such-container', mode: 'sim', offset, rows: [] });
  assert.equal(sessionExists(name), true);
  assert.equal(rigTmux.sessionMatches(name, instance), true);
  assert.equal(rigTmux.sessionMatches(name, instance + 'x'), false);
  assert.equal(rigTmux.sessionMatches(name, undefined), false);
  assert.ok(Number.isSafeInteger(rigTmux.panePid(name, 'db')) && rigTmux.panePid(name, 'db') > 1);
  assert.equal(rigTmux.panePid(name, 'no-such-window'), null);
  // A session without a tag matches no run, and is left alone.
  assert.equal(realTmux('new-session', '-d', '-s', untagged, 'sleep 60').status, 0);
  assert.equal(rigTmux.sessionMatches(untagged, instance), false);
  assert.throws(() => killSession(untagged), /carries no checkout tag/);
  assert.equal(sessionExists(untagged), true);
  assert.equal(realTmux('kill-session', '-t', '=' + untagged).status, 0);
  // Another checkout's session: the same name could be this checkout's at that offset, and it is left alone.
  const foreign = name + '-other';
  assert.equal(realTmux('new-session', '-d', '-s', foreign, 'sleep 60', ';', 'set-option', '-t', '=' + foreign + ':', '@novagift_checkout', 'f'.repeat(64)).status, 0);
  t.after(() => sessionExists(foreign) && realTmux('kill-session', '-t', '=' + foreign));
  assert.equal(rigTmux.foreignSessionProblem(foreign, 77), anothers(foreign, 77));
  assert.throws(() => killSession(foreign, 77), (error) => error.message === anothers(foreign, 77));
  assert.equal(sessionExists(foreign), true);
  assert.equal(rigTmux.foreignSessionProblem(name, 77), null, 'this checkout\'s own session carries this checkout\'s tag');
  assert.equal(killSession(name), true);
  assert.deepEqual([sessionExists(name), sessionExists(untagged)], [false, false]);
  assert.equal(rigTmux.sessionMatches(name, instance), false, 'a session that is gone matches nothing');
});

test('rig:up --tmux --no-reload reaches the process in its window, and a start without it does not', () => {
  assert.match(rigTmux.windowCommand('web', { mode: 'sim', offset: 1000, noReload: true }), / '--proc' 'web' '--no-reload'$/);
  assert.doesNotMatch(rigTmux.windowCommand('web', { mode: 'sim', offset: 1000 }), /no-reload/);
});
