// On Windows with WSL2 the rig runs in WSL but the browser (and its wallet
// extension) runs on Windows. Windows forwards its localhost to loopback
// listeners in WSL, so 127.0.0.1:<web port> works from both sides; this probe
// asks the Windows side itself, through its own curl.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const WINDOWS_CURL = '/mnt/c/Windows/System32/curl.exe';

/** { tested: false } off WSL; otherwise whether Windows got HTTP 200 from the URL. */
export function windowsReach(url) {
  if (!existsSync(WINDOWS_CURL)) return { tested: false };
  const result = spawnSync(WINDOWS_CURL, ['-s', '-m', '10', '-o', 'NUL', '-w', '%{http_code}', url], { encoding: 'utf8', timeout: 20_000 });
  const code = (result.stdout ?? '').trim();
  return { tested: true, ok: code === '200', code: code || 'no answer' };
}
