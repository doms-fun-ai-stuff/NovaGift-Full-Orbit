import { useEffect, useRef, useState } from 'react';
import { lookupName, validName, type NameMatch } from '@/api/names.api';
import { useRetrySeconds } from '@/components/guest/useTicketStatus';
import { useAppSettings } from '@/hooks/useAppSettings';
import { ApiError } from '@/lib/api/errors';
import { identityGeneration, identitySession, mayUseNames, useIdentityGeneration } from '@/lib/identitySession';

const unchecked = 'Your wallet was not checked. Sign in again to use a username.';
const otherSigners = 'This wallet cannot use usernames, because its own key is not its only signer or cannot authorize every operation alone. Enter a wallet address instead.';
const changed = 'This username no longer matches the wallet you confirmed. Look it up again.';
function reason(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'username_wallet_limit' || error.code === 'username_not_verified') return error.message;
    if (error.status === 429) return 'Too many username lookups. Try again shortly.';
    if (error.code === 'no_match') return 'No match.';
    if (error.code === 'username_changed') return changed;
    if (error.code === 'usernames_disabled') return 'Usernames are switched off. Enter a wallet address instead.';
    if (error.code === 'checked_session_required') return unchecked;
    if (error.code === 'sole_signer_required') return otherSigners;
  }
  return 'Username not checked. Try again shortly.';
}

type Choice = { generation: string; retryInput?: string; text: string; match?: NameMatch; error?: string };

/** A match belongs only to the current session and exact input. Editing,
 * switching to an address or leaving the wallet invalidates any pending answer. */
export function useGiftUsername(retryInput?: string) {
  const { verifiedNames, boundGifts } = useAppSettings();
  const enabled = verifiedNames && boundGifts;
  const generation = useIdentityGeneration();
  const [choice, setChoice] = useState<Choice>();
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const [retryAt, setRetryAt] = useState(0);
  const wait = useRetrySeconds(retryAt);
  const current = enabled && choice?.generation === generation && choice.retryInput === retryInput ? choice : undefined;
  const status = identitySession()?.accountStatus;
  const checked = mayUseNames(status);

  useEffect(() => {
    setBusy(false);
    setChoice(retryInput ? { generation, retryInput, text: retryInput } : undefined);
    setRetryAt(0);
    return () => request.current?.abort();
  }, [generation, enabled, retryInput]);

  function edit(text?: string) {
    request.current?.abort();
    setBusy(false);
    setChoice(text === undefined ? undefined : { generation, retryInput, text });
  }
  function refuse(error: unknown) {
    if (!current || generation !== identityGeneration()) return;
    if (error instanceof ApiError && error.retryAt) setRetryAt(error.retryAt);
    setChoice({ generation, retryInput, text: current.text, error: reason(error) });
  }
  async function find(recheck = false) {
    if (busy || wait || !current || !checked || !validName(current.text)) return false;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const match = await lookupName(current.text, controller.signal);
      if (controller.signal.aborted || identityGeneration() !== generation) return false;
      if (recheck && (match.name !== current.match?.name || match.wallet !== current.match.wallet || match.network !== current.match.network)) {
        setChoice({ generation, retryInput, text: current.text, error: changed });
        return false;
      }
      setChoice({ generation, retryInput, text: current.text, match });
      return true;
    } catch (error) {
      if (!controller.signal.aborted) refuse(error);
      return false;
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return { enabled, current, match: checked ? current?.match : undefined, checked,
    refused: checked ? undefined : status === 'unsupported signers' ? otherSigners : unchecked, busy, wait, edit, find, refuse };
}
