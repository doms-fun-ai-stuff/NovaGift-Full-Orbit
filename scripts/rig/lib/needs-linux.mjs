// The doctor, the launcher (launcher.mjs, for every start that uses it) and the two starters with a way of their own import
// this file before every other. On Windows itself a person then reads one sentence, before anything is checked, written or
// fetched: the rig needs Linux, or WSL2 on Windows.

/** What to do instead on Windows itself, or null on every other system. */
export const windowsSentence = (platform) =>
  platform === 'win32'
    ? 'This is Windows itself, where the NovaGift demo does not run: it needs Linux or WSL2. Nothing was started. Open a WSL2 shell, clone the repository there and start again (README.md, "What you need").'
    : null;

/** The same for the two commands that prove with ss and /proc which programs are their own: a Mac has neither. */
export const macSentence = (platform, command) =>
  platform === 'darwin'
    ? `npm run ${command} needs Linux or WSL2, and this is a Mac. Nothing was started. Run npm run demo and make the same walk by hand (README.md, "What to try first").`
    : null;

const refuse = (sentence) => {
  if (!sentence) return;
  console.error(sentence);
  process.exit(1);
};

/** For those two commands, before they do anything. */
export const refuseOnMac = (command) => refuse(macSentence(process.platform, command));

refuse(windowsSentence(process.platform));
