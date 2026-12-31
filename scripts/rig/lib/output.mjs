// Terminal output helpers: one aligned, optionally coloured line per check.
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const COLOR = { PASS: 32, WARN: 33, FAIL: 31, SKIP: 90 };

export function formatCheck({ id, status, detail }) {
  const tag = status.padEnd(4);
  return `${useColor ? `\x1b[${COLOR[status]}m${tag}\x1b[0m` : tag}  ${id.padEnd(20)} ${detail}`;
}

export const say = (message) => console.log(`[rig] ${message}`);
