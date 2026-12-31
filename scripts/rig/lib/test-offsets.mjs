// The port offsets of the rig's own test files, which run side by side: file name to offset, and the last one where a file
// uses several. No port of one file's copy may come within 100 of another's; a copy's ports are 24000, 24002, 24003, 24025,
// 24080, 24090, 25173 and 25432 plus the offset. A new test file that binds ports takes a new entry here.
export const TEST_OFFSETS = {
  'reset.test.mjs': [1255],
  'down.test.mjs': [1815],
  'lib/checks.test.mjs': [2795],
  'lib/foreign-checkout.test.mjs': [3391, 3399],
  'lib/listeners.test.mjs': [3765],
  'lib/usdc-launch.test.mjs': [4335],
  'lib/safety-launch.test.mjs': [5305, 5306],
  'lib/safety-launch-files.test.mjs': [5875],
};
