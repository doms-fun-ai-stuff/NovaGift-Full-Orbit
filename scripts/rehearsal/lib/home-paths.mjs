// Spellings of a person's home folder that must never be published, so that no
// archived file or report names one: the plain Linux and macOS forms (a home or
// Users folder followed by a name, or the root folder), the Windows Users folder,
// the same with JSON-escaped slashes, URL-encoded or double-encoded slashes,
// slashes written as JSON unicode escapes, a tilde with or without a user name,
// a WSL folder seen from Windows (wsl.localhost or wsl$, then a distribution,
// then home or root), and the shell's HOME variable followed by a slash.
// Backslashes may be doubled, as they are inside JSON text. The patterns are
// below; this comment spells none of them out, so the file passes its own check.
export const HOME_PATH_PATTERNS = Object.freeze([
  /\/(home|Users)\/[^\s"'/]+|\/root(?=\/)/,
  /[A-Za-z]:\\{1,2}Users\\{1,2}/,
  /\\+\/(home|Users|root)\\+\//,
  /%2F(home|Users|root)(%2F|\/)/i,
  /(^|[\s"'`(=,:[])~\/[^\s"'`]/,
  /wsl(\.localhost|\$)[\\/]+[^\\/\s"']+[\\/]+(home|root)[\\/]/i,
  /%252F(home|Users|root)(%252F|%2F|\/)/i,
  /\\+u002f(home|users|root)(\\+u002f|\/)|\/(home|users|root)\\+u002f/i,
  /(^|[\s"'`(=,:[])~[A-Za-z_][A-Za-z0-9._-]{0,31}[\\/]/,
  /\$\{?HOME\}?[\\/]/,
]);

/** True when the text holds a home-folder path in any of the spellings above. */
export const holdsHomePath = (text) => HOME_PATH_PATTERNS.some((pattern) => pattern.test(String(text ?? '')));
