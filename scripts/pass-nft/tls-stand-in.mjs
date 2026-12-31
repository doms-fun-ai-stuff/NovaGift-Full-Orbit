// For reads-relay.test.mjs and first-contact-rehearsal.mjs only: what a server on this machine needs to stand in for
// the one host that the reads-only relay speaks to, with real TLS between the two. first-contact.mjs uses none of it.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A certificate for a made-up name, signed by its own key and good for one day, and that key. openssl makes both in a
 * new folder that only this user can read; they are read into memory and the folder is removed before this returns.
 */
export function throwawayCertificate(name) {
  if (!/^[a-z0-9.-]{3,60}$/.test(name)) throw new Error('The stand-in needs a plain host name');
  const dir = mkdtempSync(join(tmpdir(), 'pass-nft-stand-in-'));
  try {
    const [config, key, cert] = ['req.cnf', 'key.pem', 'cert.pem'].map((file) => join(dir, file));
    writeFileSync(config, `[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN=${name}\n[ext]\nbasicConstraints=CA:TRUE\nsubjectAltName=DNS:${name}\n`, { mode: 0o600 });
    execFileSync(
      '/usr/bin/openssl', // by its whole path: no folder of PATH decides which program this is
      ['req', '-x509', '-config', config, '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-keyout', key, '-out', cert],
      { stdio: 'ignore', timeout: 20_000 }
    );
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A name lookup that answers this machine for any name: the made-up name has no address anywhere. */
export const thisMachine = (name, options, done) =>
  options?.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4);
