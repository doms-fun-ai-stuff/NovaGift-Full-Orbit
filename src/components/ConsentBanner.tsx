import { useConsent } from '../contexts/ConsentContext.helpers';
import '@/components/untitled-ui/fields.css';

/**
 * What NovaGift keeps, and its one optional part. It stands at the end of the page and lies over nothing: nothing
 * optional happens before an answer, so it need not stop anybody who came to collect or to send a gift.
 * The one choice is "functional", which keeps the choices made in Settings (PreferencesContext); Settings has the same switch.
 */
export function ConsentBanner() {
  const { showConsentBanner, rejectOptional, updatePreferences, dismissBanner } = useConsent();
  if (!showConsentBanner) return null;

  const keepChoices = () => {
    updatePreferences({ functional: true });
    dismissBanner();
  };

  return (
    // Beside the side navigation where a page has one; it is fixed, so the page leaves it its width.
    <section
      aria-labelledby="nv-consent-title"
      className="border-t border-[var(--nv-line)] bg-[var(--nv-panel)] font-inter text-[var(--nv-text)] [.nova-shell~&]:ml-[var(--rail)]"
    >
      <div className="mx-auto flex max-w-6xl flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex-1">
          <h3 id="nv-consent-title" className="mb-1 font-inter text-base font-bold tracking-[-0.03em]">
            We respect your privacy
          </h3>
          <p className="text-sm text-[var(--nv-muted)]">
            NovaGift keeps in this browser what it needs to work, such as your wallet connection, your sign-in and the gifts you have started. The
            server’s log may note when a wallet connects or signs, with the start of its address and your browser. Nothing here is for advertising.
          </p>
          <p className="mt-1 text-sm text-[var(--nv-muted)]">
            Your choices from Settings, such as the default expiry of a new gift, are kept only if you allow it, here or in Settings.
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:gap-3">
          <button type="button" onClick={rejectOptional} className="st-btn">
            Necessary Only
          </button>
          <button type="button" onClick={keepChoices} className="st-btn st-primary">
            Keep my choices too
          </button>
        </div>
      </div>
    </section>
  );
}
