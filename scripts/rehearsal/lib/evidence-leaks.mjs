// Test helper (not a test): what a rehearsal evidence file must never hold, checked
// by what the data is rather than by the letters it contains. Public account ids are
// random base32, so one id in a few hundred spells "XDR" (and, more rarely, "SECRET"
// or "ENVELOPE"); a word search over the whole text failed on such an id. Instead:
//   - no secret key: "S" and 55 base32 letters standing alone, or glued to other
//     letters when its checksum says it is a secret key (public ids start with G,
//     contracts with C, muxed ids with M; hashes are lower-case hex);
//   - no field named for an envelope, XDR, a signature, a seed or a secret, except a
//     key that is itself a public id (balancesStart is keyed by account id);
//   - no transaction envelope under any name: a base64 run that decodes as one, also
//     once lines wrapped at 76 columns are joined or a URL's %-escapes are decoded;
//   - no other signed bytes: base64 that decodes to 64 bytes or more (a signature is
//     64), or hex longer than a 64-character hash (a 72-hex claimable balance id is
//     public); a URL path of route words, ids and hashes is not base64;
//   - no raw key: 64 hex characters as a whole field value under a name that is not a
//     hash or an id (a hash looks the same, so free text cannot be judged), or 32
//     bytes of mixed-case base64.
// A problem names the kind and the place, never the value.
import { StrKey, xdr } from '@stellar/stellar-sdk';

const SECRET_KEY = /\bS[A-Z2-7]{55}\b/;
const SIGNED_FIELD = /envelope|xdr|signature|seed|secret/i;
const PUBLIC_ID_KEY = /^(?:[A-Za-z0-9]{1,12}:)?(?:[GC][A-Z2-7]{55}|M[A-Z2-7]{68})$/;
const HASH_OR_ID_KEY = /hash|(^|[a-z_])id$|^id|Id$|paging_?token/i;
const BASE64_RUN = /[A-Za-z0-9+/]{40,}={0,2}/g;
const HEX = /^[0-9a-f]+$/i;
const CLAIMABLE_BALANCE_ID = /^00000000[0-9a-f]{64}$/i;

const isPublicId = (token) =>
  StrKey.isValidEd25519PublicKey(token) || StrKey.isValidContract(token) || StrKey.isValidMed25519PublicKey(token);

function isEnvelope(token) {
  try {
    xdr.TransactionEnvelope.fromXDR(token, 'base64');
    return true;
  } catch {
    return false;
  }
}

/** A URL path made of route words, public ids, hex and numbers ("/accounts/G…/transactions/<hash>"), not base64. */
const isUrlPath = (token) =>
  token.includes('/') && token.split('/').every((part) => part === '' || /^[a-z][a-z_-]*$/.test(part) || /^\d+$/.test(part) || HEX.test(part) || isPublicId(part));

/** What kind of signed data a base64-alphabet run is, or null when it is harmless. */
function signedBytes(token) {
  if (isPublicId(token)) return null;
  if (HEX.test(token)) return token.length > 64 && !CLAIMABLE_BALANCE_ID.test(token) ? 'hex longer than a transaction hash (signed bytes?)' : null;
  if (isEnvelope(token)) return 'a transaction envelope';
  if (isUrlPath(token)) return null;
  const bytes = Buffer.from(token, 'base64').length;
  if (bytes >= 64) return 'base64 data of 64 bytes or more (signed bytes?)';
  if (bytes === 32 && /[a-z]/.test(token) && /[A-Z0-9+/]/.test(token) && /^[A-Za-z0-9+/]{43}=?$/.test(token)) return '32 bytes of base64 (a raw key?)';
  return null;
}

/** Secret keys anywhere in the text: standalone, or glued to letters with a valid checksum. */
function holdsSecretKey(text) {
  if (SECRET_KEY.test(text)) return true;
  for (let i = text.indexOf('S'); i !== -1; i = text.indexOf('S', i + 1)) {
    const candidate = text.slice(i, i + 56);
    if (/^S[A-Z2-7]{55}$/.test(candidate) && StrKey.isValidEd25519SecretSeed(candidate)) return true;
  }
  return false;
}

function fieldProblems(value, path, problems, key = '') {
  if (Array.isArray(value)) value.forEach((item, i) => fieldProblems(item, `${path}[${i}]`, problems, key));
  else if (value && typeof value === 'object') {
    for (const [name, item] of Object.entries(value)) {
      if (!PUBLIC_ID_KEY.test(name) && SIGNED_FIELD.test(name)) problems.push(`a field named for signed or secret data at ${path}.${name}`);
      fieldProblems(item, `${path}.${name}`, problems, name);
    }
  } else if (typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value) && !HASH_OR_ID_KEY.test(key)) {
    problems.push(`64 hex characters outside a hash field (a raw key?) at ${path}`);
  }
}

/** Envelopes split by line wrapping, or %-escaped in a URL, joined back for the envelope test only. */
function rejoined(text) {
  const joined = text.replace(/([A-Za-z0-9+/=])(?:\\r)?(?:\\n|\r?\n)(?=[A-Za-z0-9+/])/g, '$1');
  let decoded = text;
  try {
    decoded = text.replace(/%[0-9A-Fa-f]{2}/g, (escape) => decodeURIComponent(escape));
  } catch {
    // a malformed escape: keep the text as it is
  }
  return [joined, decoded].filter((variant) => variant !== text);
}

/** Problems found in an evidence text (JSON or plain); empty when it holds no envelope, signed bytes or secret. */
export function evidenceLeaks(text) {
  const problems = [];
  if (holdsSecretKey(text)) problems.push('a secret key (S followed by 55 base32 letters)');
  try {
    fieldProblems(JSON.parse(text), '$', problems);
  } catch {
    // Not JSON: there are no field names to check.
  }
  for (const [token] of text.matchAll(BASE64_RUN)) {
    const kind = signedBytes(token);
    if (kind) problems.push(`${kind} at character ${text.indexOf(token)}`);
  }
  for (const variant of rejoined(text)) {
    if ([...variant.matchAll(BASE64_RUN)].some(([token]) => isEnvelope(token))) {
      problems.push('a transaction envelope (wrapped or URL-encoded)');
      break;
    }
  }
  return problems;
}
