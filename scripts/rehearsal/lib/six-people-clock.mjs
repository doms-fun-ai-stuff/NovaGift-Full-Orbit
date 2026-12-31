// The clock of the copy that the six people use. Their story needs it moved forward by days; whoever uses the copy next
// needs it at real time. So the run starts only on a clock at real time and puts it back when it ends, whatever ends it.
import { describeOffset, readOffset, runClock } from '../../rig/clock.mjs';

const putItBack = (offset) => 'RIG_PORT_OFFSET=' + offset + ' npm run rig:clock -- reset';

/** Why the run does not start: the clock of this copy is moved already. Null at real time. It is not put back here. */
export function clockProblem(clock, offset) {
  const moved = readOffset(clock.NOVAGIFT_CLOCK_FILE);
  if (moved === 0) return null;
  return 'The clock of this copy is moved already (' + describeOffset(moved) + '), so the run does not start. Put it back with: ' + putItBack(offset);
}

/** Puts the clock back to real time. What to say about it, in one line; null when it had not moved. It never throws. */
export function putClockBack(clock, offset) {
  const moved = readOffset(clock.NOVAGIFT_CLOCK_FILE);
  if (moved === 0) return null;
  let problem;
  try {
    const { code, lines } = runClock(['reset'], clock);
    problem = code === 0 ? null : lines.join(' ');
  } catch (error) {
    problem = error.code ?? error.message;
  }
  if (problem) return "The rig's clock is still moved (" + describeOffset(moved) + ') and could NOT be put back (' + problem + '). Put it back with: ' + putItBack(offset);
  return "The rig's clock was moved (" + describeOffset(moved) + ') and is back to real time.';
}

/**
 * From here on the clock goes back as the last thing this process does: after the observer's last answer, a failure, a
 * refusal or Ctrl+C. It hangs on the process's own end because Playwright can end it too, with a Ctrl+C handler of its own.
 */
export function clockGoesBackAtTheEnd(clock, offset, say) {
  process.once('exit', () => {
    const line = putClockBack(clock, offset);
    if (line) say(line);
  });
}
