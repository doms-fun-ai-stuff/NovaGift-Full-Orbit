// What a copy must offer before the judge's journey (tests/rig/usdc/judge-journey.spec.ts) is played on it: what npm run demo
// gives a judge. Read from the running copy itself, so that no journey starts on a copy that could only fail it.

/** Why the journey cannot be played on this copy, or null. prompt: what the web server says of the simulated wallet's window. */
export async function judgeCopyProblem({ web, horizon, prompt, read = fetch }) {
  const json = async (url) => {
    try {
      const res = await read(url);
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  };
  const [settings, health] = [await json(`${web}/api/qr/settings`), await json(`${horizon}/health`)];
  if (!settings) return 'the copy does not answer';
  if (settings.network !== 'simulated' || health?.role !== 'sim-horizon') return 'the copy is not the local simulation';
  if (settings.studioUsdcFunding !== true) return 'the copy does not offer paying an event from USDC (npm run demo has to switch it on)';
  if (settings.usdcPayouts !== true) return 'the copy does not offer guests USDC';
  if (health.simulatedFriendbotUsdc !== '250') return 'the copy gives a new wallet no simulated 250 USDC (npm run demo has to switch it on)';
  if (prompt !== 'false' && prompt !== 'not set') return `the simulated wallet's window is ${prompt === 'true' ? 'on: a judge\'s wallet signs without asking' : 'unknown: the web server gave no answer'}`;
  return null;
}
