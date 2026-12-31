import { useEffect, useState } from 'react';
import { fetchNameOwner, type NameOwner } from '@/api/names.api';

export function useNameOwner(enabled: boolean) {
  const [owner, setOwner] = useState<NameOwner | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const request = new AbortController();
    setFailed(false);
    fetchNameOwner(request.signal).then(
      result => { if (!request.signal.aborted) setOwner(result); },
      () => { if (!request.signal.aborted) setFailed(true); },
    );
    return () => request.abort();
  }, [enabled, attempt]);

  return { owner: enabled ? owner : null, setOwner, failed: enabled && failed, retry: () => setAttempt(n => n + 1) };
}
