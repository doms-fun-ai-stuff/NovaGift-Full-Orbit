import * as Dialog from '@radix-ui/react-dialog';
import { dismissThankYouClosed, useThankYouClosed } from './thankYouClosed';
import '@/components/untitled-ui/fields.css';
import '@/components/ui/modal.css';
import './thanks.css';

const WHY = {
  'another-tab': 'This thank-you was closed because you signed out, or changed wallet, in another tab.',
  here: 'This thank-you was closed because the connected wallet changed.',
} as const;

/**
 * Takes the place of a thank-you that was open (or still opening) when the wallet changed. The pages, and the
 * dialog with them, are thrown away at that moment so that nothing of the previous wallet stays on screen; this
 * says why that happened and how to read the note again. It is mounted once, outside the pages (App.tsx), and
 * shows nothing private: it does not know which thank-you it was.
 */
export function ThankYouClosedNotice() {
  const cause = useThankYouClosed();
  return (
    <Dialog.Root open={cause !== null} onOpenChange={(open) => !open && dismissThankYouClosed()}>
      <Dialog.Portal>
        <Dialog.Overlay className="np-overlay ng-thanks-overlay fixed">
          <Dialog.Content
            data-testid="thank-you-closed"
            aria-describedby="thank-you-closed-text"
            onCloseAutoFocus={(event) => {
              // No control opened this notice. Focus goes to the bell, where the note is found again after signing in.
              const bell = document.querySelector<HTMLElement>('button[aria-label^="Notifications, "]');
              if (!bell) return;
              event.preventDefault();
              bell.focus();
            }}
            className="np-modal ng-thanks-dialog"
          >
            <Dialog.Title className="ng-thanks-dialog-title">Thank-you closed</Dialog.Title>
            <div id="thank-you-closed-text" role="status" className="ng-thanks-dialog-text">
              <p data-testid="thank-you-closed-why">{cause ? WHY[cause] : ''}</p>
              <p data-testid="thank-you-denied">Sign in with the wallet that sent this gift to read it.</p>
              <p data-testid="thank-you-closed-how">It is kept for you: open it again from the bell, or from Thank-yous on the Activity page.</p>
            </div>
            <div className="ng-thanks-actions">
              <Dialog.Close className="st-btn st-primary ng-thanks-link">Close</Dialog.Close>
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
