/**
 * The caller of a signing request no longer wants it (its page was left, or another wallet took over the tab)
 * by the time the wallet was about to be asked: the wallet was not asked.
 */
export class SignNotWantedError extends Error {
  constructor() {
    super('The signing request was withdrawn before the wallet was asked.');
    this.name = 'SignNotWantedError';
  }
}
