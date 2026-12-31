/**
 * Plain-language messages for the API's snake_case error codes. Hosts and guests
 * see these instead of raw codes; unknown codes fall back to the server's text.
 */
const MESSAGES: Record<string, string> = {
  // Funding a QR event
  invalid_tx_hash: 'That is not a transaction hash. Paste the 64-character hash shown by your wallet or the explorer.',
  deposit_not_found: 'That transaction is not on the Stellar ledger yet. It can take a few seconds to appear.',
  deposit_already_used: 'That payment is already recorded for another event, so it cannot fund this one.',
  deposit_failed: 'That transaction failed on the Stellar ledger, so no funds arrived. The network charged its fee.',
  deposit_wrong_network: 'That transaction belongs to a different Stellar network. Pay on Testnet.',
  deposit_bad_shape: 'That transaction must contain exactly one XLM payment and nothing else.',
  deposit_wrong_source: 'That payment came from a different wallet. Pay from the wallet that owns this event.',
  deposit_wrong_destination: "That payment went to a different address, not NovaGift's funding address.",
  deposit_wrong_asset: 'That payment was not in XLM.',
  deposit_memo_mismatch: "That payment's memo does not match this event's memo, so it cannot be credited here.",
  horizon_unavailable: 'The Stellar network could not be reached to check this. Nothing was recorded; try again shortly.',
  distribution_not_configured: 'Funding is not set up on this server yet: there is no distribution account.',
  funding_required: 'Fund this event first. Activation needs the full gift budget to be deposited and verified.',
  event_funding_locked: 'The number of gifts and the amount are locked once funding has arrived.',
  // Recipients and STANDARD projects
  recipients_locked: 'Recipients are locked once funding has arrived or gifts were sent, so this list can no longer change.',
  duplicate_email: 'Each recipient needs a different email address; this one is already on the list.',
  not_standard: 'This action only applies to a project that emails gifts to recipients.',
  no_recipients: 'Add at least one recipient first.',
  recipient_email_required: 'Every recipient needs an email address so their gift can be sent.',
  invalid_amount: 'Every amount needs a number of XLM with at most 7 decimals.',
  not_prepared: 'Prepare funding first, so the recipients and the total are fixed.',
  prepare_again: 'The recipients changed since funding was prepared. Prepare funding again to update the total.',
  // Ending and refunds
  nothing_to_refund: 'There is nothing to take back: every unit of this budget is paid, held for a claim, or already asked back to your wallet.',
  project_still_active: 'End the event first. Unspent funds can be taken back once no new claims can arrive.',
  // Activating, generating tickets or emailing them on an event the host ended.
  project_ended: 'This event has ended, so it cannot be activated again and no more tickets can be generated or emailed.',
  event_over: "The event's end time has passed, so no more tickets can be generated or emailed. Saved spots keep their own times.",
  owner_wallet_missing: 'This project has no owner wallet on record, so there is nowhere to send the refund.',
  owner_account_missing: "The owner's account does not exist on the Stellar network, so the refund cannot be sent to it.",
  owner_wallet_requires_memo:
    'Your wallet only accepts payments with a memo, and a refund carries none, so nothing was sent. Switch that setting off in your wallet, then try again.',
  // Creating an event
  budget_exceeded: 'The gifts add up to more than the project budget. Lower the count or the amount, or raise the budget.',
  amount_below_minimum: 'Each gift must be at least 1 XLM: a smaller payment cannot open a new Stellar account.',
  invalid_dates: 'The event must end after it starts.',
  invalid_local_time: 'That time does not exist in this timezone because the clocks change. Pick another time.',
  invalid_timezone: 'Your device reported a timezone the server does not recognise.',
  missing_time_fields: 'Enter a start and end date and time.',
  skin_locked: 'That design needs more Aura Points than you have. Choose an unlocked design.',
  // Tickets and invitations
  code_not_found: 'We could not find this ticket. Check the link or scan the QR code again.',
  invalid_code: 'We could not find this ticket. Check the link or scan the QR code again.',
  code_used: 'This ticket has already been used.',
  code_already_used: 'This ticket has already been used.',
  code_reserved: 'This ticket is being held for a guest who saved their spot.',
  code_assigned: 'This ticket is already assigned to a contact, so it cannot be emailed to someone else.',
  ticket_already_invited: 'This ticket was already emailed to a different address. Choose a ticket that has not been sent yet.',
  ticket_already_exported:
    "This ticket was already exported (downloaded or in a CSV), so it may already be in someone else's hands. Choose a ticket that has not been exported.",
  recipients_changed: 'The recipients changed since this page was loaded, so nothing was sent. Check them, then send again.',
  assigned_event_no_invites: 'Tickets of an Assigned event cannot be emailed. Give each guest their QR ticket instead.',
  code_bound_to_contact:
    "This ticket is set aside for a named guest, so its spot cannot be saved by email. Claim it with that guest's wallet instead.",
  // Claiming
  invalid_wallet: 'That is not a valid Stellar address. It starts with G and is 56 characters long.',
  destination_is_distribution:
    "That is NovaGift's own address for paying out gifts, so nothing would reach you. Enter the address of your own Stellar wallet.",
  destination_requires_memo:
    'That address belongs to a service that needs a memo (often an exchange). Use the address of your own personal wallet instead.',
  budget_exhausted: 'Every gift for this event is claimed or held at the moment.',
  pool_exhausted: 'Every gift for this event is claimed or held at the moment.',
  event_inactive: 'This event is not open for claims right now.',
  project_inactive: 'This event has not been activated by its host yet.',
  wallet_mismatch: 'This ticket is assigned to a different wallet.',
  contact_wallet_missing:
    'This ticket is set aside for a named guest whose wallet the host has not recorded yet, so it cannot be claimed. Ask the host.',
  wallet_not_activated: 'This wallet is not activated on Stellar yet. Use a funded Stellar wallet.',
  // Save My Spot and Claim Passes
  window_closed: 'Save My Spot is only available while the event is running.',
  pass_exists: 'A Claim Pass for this email already exists. Check your inbox, or ask the host for a new link.',
  already_redeemed: 'This Claim Pass has already been used.',
  // Revoking or resending a pass the guest has just collected.
  pass_redeemed: 'This gift was already collected, so it can no longer be revoked or resent.',
  token_used: 'This link has already been used.',
  token_expired: 'This link has expired.',
  pass_expired: 'This Claim Pass has expired.',
  pass_not_found: 'We could not find this Claim Pass. It may have expired or been replaced by a newer email.',
  // Contacts
  duplicate_contact: 'A contact with this email or wallet is already in your contacts.',
  email_or_wallet_required: 'A contact needs an email address or a Stellar wallet.',
  contact_not_found: 'That contact no longer exists.',
  // Signing in
  server_account: "That is NovaGift's own sign-in account, not a wallet. Sign in with your own Stellar wallet.",
  // General
  validation_failed: 'Some details are missing or invalid. Check them and try again.',
  forbidden: 'You do not have access to this event.',
  project_not_found: 'This event no longer exists.',
};

/** The answer does not say whose limit it was: a ticket's own, or that of an internet connection which everyone on one Wi-Fi shares. So the second is said only as possible. */
const rateLimited = (retryAt?: number): string => {
  const minutes = retryAt ? Math.ceil((retryAt - Date.now()) / 60_000) : 1;
  return 'Too many requests right now. Others on the same internet connection may count too. ' +
    `Wait ${minutes > 1 ? `${minutes} minutes` : 'a minute'}, then try again.`;
};
export const NETWORK_ERROR_MESSAGE = 'Could not reach NovaGift. Check your connection and try again.';

/** What the same code means when the host takes unspent funds back. */
export const REFUND_MESSAGES: Record<string, string> = {
  horizon_unavailable:
    "The Stellar network could not be reached to check your account. Nothing was refunded; try again in a minute.",
};

/** What the codes of POST /api/outbox/:id/retry mean for a failed payout or refund. */
export const RETRY_MESSAGES: Record<string, string> = {
  job_not_found: 'This payment could not be found for your account, so nothing was sent again.',
  job_not_failed: 'This payment is already being sent again.',
  payout_changed: 'This payment was already tried again in the meantime and could not be confirmed. This press sent nothing: press Try again once more.',
  horizon_unavailable:
    'The Stellar network could not be reached to check whether this payment already went through, so nothing was sent again (that could pay twice). Try again in a minute.',
};

/** What the same code means when a guest claims a gift (or redeems a pass). */
export const CLAIM_MESSAGES: Record<string, string> = {
  usdc_trustline_required:
    'Your wallet cannot receive USDC right now (it needs a USDC trustline). Nothing was claimed: XLM is selected, so you can confirm again.',
  usdc_unavailable:
    'USDC is not available at the moment, so nothing was claimed. XLM is selected: confirm again to receive XLM.',
  usdc_quote_changed:
    'The USDC quote changed and now promises less than this page showed, so this attempt claimed nothing. The summary below shows what you can confirm now.',
  horizon_unavailable:
    'The Stellar network could not be reached to check your address. Nothing was claimed and your ticket is untouched: try again in a minute.',
};

const SERVER_WORDED = new Set(['wallet_not_activated']);

/** `overrides` lets a caller word a code for its own context (see CLAIM_MESSAGES). */
export function messageForError(
  code: string | undefined,
  status?: number,
  serverMessage?: string,
  overrides: Record<string, string> = {},
  retryAt?: number,
): string {
  if (status === 429 && code === 'username_wallet_limit') {
    const minutes = retryAt && Math.max(1, Math.ceil((retryAt - Date.now()) / 60_000));
    const when = minutes ? `in ${minutes} minute${minutes === 1 ? '' : 's'}` : 'later';
    return 'NovaGift has checked 120 usernames for your wallet in the last hour, the most for one wallet. ' +
      `Nothing was added. Try again ${when}, or add the recipient by wallet address.`;
  }
  // Only a direct QR claim carries the precise wait for its five-minute window.
  if (status === 429 && code === 'claim_rate_limited' && serverMessage) return serverMessage;
  // A caller's own words for a pace it knows (the server's look for payments, say) come before the general limit's.
  if (status === 429 && code && code !== 'rate_limited' && overrides[code]) return overrides[code];
  if (status === 429 || code === 'rate_limited') return rateLimited(retryAt);
  // The server names the exact amounts in these refusals (for example the new-wallet minimum).
  if (code && SERVER_WORDED.has(code) && serverMessage) return serverMessage;
  if (code && overrides[code]) return overrides[code];
  if (code && MESSAGES[code]) return MESSAGES[code];
  return serverMessage || 'Something went wrong. Please try again.';
}
