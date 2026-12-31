// One label per account, for everything the rehearsal tools write: audit
// reports, the archive index and the supplements. The evidence files name
// accounts by role, and one role can mean different accounts in different
// files. On 2026-12-20 "guestB" was the rig wallet GCIZ...3WWK in the snapshot
// and the persona run, but a fresh wallet GBPN...EOY7 in the Volunteer Night
// journey; "guestC" was GDZP...ASGJ in the snapshot and GAIG...6T2T in the
// persona run. The rules:
//   - a snapshot name is the account's label (the snapshot is read from the
//     wallet files before the first transaction);
//   - otherwise the first role a file gives it, qualified with the file's
//     journey when the role is bare ("guestB" in rig-testnet.json becomes
//     "volunteer-night.guestB");
//   - when two accounts' labels end in the same role ("guestB" and
//     "volunteer-night.guestB"), both carry the key's last four characters:
//     "guestB (...3WWK)" and "volunteer-night.guestB (...EOY7)";
//   - every other name a file uses is kept as an alias, with its file.
// Pure: no I/O.

/** The role a label ends in: "persona.guestC" -> "guestC". */
export const roleOf = (label) => String(label).slice(String(label).lastIndexOf('.') + 1);

/**
 * { snapshot?, evidences: [{ name, record }] } (records in run-evidence shape;
 * an adapted journey record carries its journey as `scope`) ->
 * Map(publicKey -> { label, publicKey, aliases: [{ name, file }], shared }).
 * `shared` is true when the label needed the key's tail to stay unambiguous.
 */
export function labelAccounts({ snapshot = null, evidences = [], snapshotFile = 'snapshot' }) {
  const found = new Map();
  const entry = (key) => {
    if (!found.has(key)) found.set(key, { snapshotName: null, firstName: null, aliases: [] });
    return found.get(key);
  };
  for (const [name, account] of Object.entries(snapshot?.accounts ?? {})) {
    const e = entry(account.publicKey);
    e.snapshotName ??= name;
    e.aliases.push({ name, file: snapshotFile });
  }
  for (const { name: file, record } of evidences) {
    const scope = record?.scope ?? null;
    for (const [role, key] of Object.entries(record?.accounts ?? {})) {
      const e = entry(key);
      e.firstName ??= scope && !role.includes('.') ? `${scope}.${role}` : role;
      e.aliases.push({ name: role, file });
    }
  }
  const base = new Map([...found].map(([key, e]) => [key, e.snapshotName ?? e.firstName]));
  const byRole = new Map();
  for (const [key, label] of base) {
    const role = roleOf(label).toLowerCase();
    byRole.set(role, [...(byRole.get(role) ?? []), key]);
  }
  const labels = new Map();
  for (const [key, label] of base) {
    const sharers = byRole.get(roleOf(label).toLowerCase());
    let n = 4;
    // Lengthen the tail until it tells this key from every other key sharing the role.
    while (sharers.length > 1 && sharers.some((other) => other !== key && other.slice(-n) === key.slice(-n))) n += 1;
    const aliases = [];
    for (const alias of found.get(key).aliases) {
      if (!aliases.some((a) => a.name === alias.name && a.file === alias.file)) aliases.push(alias);
    }
    labels.set(key, { label: sharers.length > 1 ? `${label} (...${key.slice(-n)})` : label, publicKey: key, aliases, shared: sharers.length > 1 });
  }
  const seen = new Map();
  for (const [key, { label }] of labels) {
    if (seen.has(label)) throw new Error(`two accounts would share the label ${label}: ${seen.get(label)} and ${key}`);
    seen.set(label, key);
  }
  return labels;
}

/** The aliases other than the label itself, as "name in file" text. */
export const aliasText = (entry) => (entry?.aliases ?? [])
  .filter((a) => a.name !== entry.label)
  .map((a) => `${a.name} in ${a.file}`)
  .join('; ');

/** True when the term appears in the text as whole words, in any case ("guest C" is not in "usdcGuest created"). */
export function termIn(text, term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'i').test(String(text ?? ''));
}
