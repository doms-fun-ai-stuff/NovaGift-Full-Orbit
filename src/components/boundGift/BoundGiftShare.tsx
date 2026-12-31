import { useEffect, useState } from 'react';
import { telegramShareUrl } from '@/api/boundGift.api';
import './bound-gift.css';

const action = 'st-btn nv-bound-action';
const shownLink = 'nv-bound-link select-all break-all font-mono';

/**
 * Copy link. When the browser refuses (no permission, no clipboard, an embedded browser) the link is shown, selectable
 * in one tap, with a sentence saying to copy it by hand. `alwaysShown`: the caller already prints the link.
 */
export function CopyLink({ link, alwaysShown = false }: { link: string; alwaysShown?: boolean }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (state !== 'copied') return;
    const timer = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(timer);
  }, [state]);

  const copy = async () => {
    try {
      // Missing in a page that is not a secure context and in some embedded browsers: that is a failed copy too.
      await navigator.clipboard.writeText(link);
      setState('copied');
    } catch {
      setState('failed');
    }
  };

  return (
    <>
      <button type="button" data-testid="bound-share-copy" className={action} onClick={copy}>
        {state === 'copied' ? 'Link copied' : 'Copy link'}
      </button>
      {state === 'failed' && (
        <span className="nv-bound-copy-failed block w-full">
          <span data-testid="bound-share-copy-failed" role="status" className="nv-bound-caution block">
            Copying did not work in this browser. Select the link and copy it by hand.
          </span>
          {!alwaysShown && (
            <span data-testid="bound-share-link" className={`block ${shownLink}`}>
              {link}
            </span>
          )}
        </span>
      )}
    </>
  );
}

/**
 * How the sender passes on a gift to a wallet (rule G11): the link itself, Telegram's share page for it with one
 * generic sentence, and Copy link. Nothing here tells NovaGift that anything was shared, and nothing here can
 * change the gift: the link is the same every time, and closing Telegram cancels nothing.
 */
export function BoundGiftShare({ link }: { link: string }) {
  return (
    <div data-testid="bound-share" className="nv-bound-share">
      <p className="nv-bound-text">The link to share. It opens the gift only for the wallet it is for:</p>
      <p data-testid="bound-share-link" className={shownLink}>
        {link}
      </p>
      <div className="nv-bound-actions">
        <a data-testid="bound-share-telegram" className={action} href={telegramShareUrl(link)} target="_blank" rel="noopener noreferrer">
          Share on Telegram
        </a>
        <CopyLink link={link} alwaysShown />
      </div>
      <p className="nv-bound-small">
        Opening Telegram does not tell us that anyone received the link, and closing it cancels nothing. The link stays the same however often you
        share it.
      </p>
    </div>
  );
}
