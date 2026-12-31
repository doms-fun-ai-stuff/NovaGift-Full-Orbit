// What a runner may say of its rig after its last journey, and whether the run may pass (run.mjs, cases/run.mjs,
// crowd/run.mjs). They stop the rig, wipe it, and stop it once more together with its database container.
//
// rig:down ends with 1 when it left something alone that it could not prove to be this copy's, when a port is still in use,
// and with --db also when the container could not be stopped or Docker could not be asked (scripts/rig/down.mjs). So only an
// exit code of 0 is proof. The last stop decides: after the wipe it looks at the session, the recorded processes, the ports
// and the container again. The first one ends with 1 also when a process was still exiting: that is named, and by itself
// fails no run. What it left alone of the recorded run keeps its run file, and for as long as one is there the reset
// refuses, so nothing it could not prove is lost.

const ended = (code) => (Number.isInteger(code) ? `ended with ${code}` : 'gave no exit code');

/**
 * claimed: the offset was still provably this copy's. down, reset, downWithDatabase: the exit codes of the three steps, null
 * for a step that was not run. Answers whether all is proven (ok), the state of the wipe alone (rigAfter, the field the
 * records always had), the words for the log, and the facts for the record.
 */
export function judgeCleanup({ claimed, down, reset, downWithDatabase } = {}) {
  const own = claimed === true;
  const ok = own && reset === 0 && downWithDatabase === 0;
  const code = (value) => (Number.isInteger(value) ? value : null);
  const record = { claimed: own, down: code(down), reset: code(reset), downWithDatabase: code(downWithDatabase), ok };
  if (!own) return { ok, rigAfter: 'not wiped: the offset was refused', words: 'NOT proven stopped, not wiped: the offset was refused', record };
  const rigAfter = reset === 0 ? 'wiped' : 'NOT wiped: rig:reset failed';
  const stopped = downWithDatabase === 0 ? 'stopped, ' : `NOT proven stopped: the last stop ${ended(downWithDatabase)}; `;
  return { ok, rigAfter, words: `${stopped}${rigAfter}${down === 0 ? '' : `; the first stop ${ended(down)}`}`, record };
}
