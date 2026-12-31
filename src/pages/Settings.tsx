import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Clock3, Database, Gift, Globe2, MonitorSmartphone, Palette, Undo2, type LucideIcon } from 'lucide-react';
import { NamePanel } from '@/components/contacts/NamePanel';
import { AppearanceChoices } from '@/components/settings/AppearanceChoices';
import { Choice } from '@/components/settings/Choice';
import { offOn } from '@/components/settings/options';
import { Modal } from '@/components/ui/Modal';
import { useConsent } from '@/contexts/ConsentContext.helpers';
import { defaults, expiryChoices, usePreferences } from '@/contexts/PreferencesContext.helpers';
import { useNetworkName } from '@/hooks/useNetworkName';
import { useToast } from '@/hooks/useToast.helpers';
import { clearRequestCache } from '@/lib/requestCache';
import './settings-page.css';

const usual = expiryChoices.find(({ id }) => Number(id) === defaults.expiryMinutes)?.label;

function Card({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <section className="ns-card">
      <h2>
        <span aria-hidden="true">
          <Icon size={19} />
        </span>
        {title}
      </h2>
      {children}
    </section>
  );
}

/** Every choice here takes effect as it is made: there is nothing to save. */
export const Settings = () => {
  const { preferences, update, persistent } = usePreferences();
  const consent = useConsent();
  const mayKeep = consent.preferences.functional;
  const network = useNetworkName();
  const queryClient = useQueryClient();
  const { addToast } = useToast();
  const [clearing, setClearing] = useState(false);

  return (
    <div className="ns-settings">
      <header>
        <h1>Settings</h1>
        <p>How NovaGift looks in this browser, and what a new gift starts with.</p>
      </header>
      <NamePanel />
      <div className="ns-grid">
        <Card icon={Palette} title="Appearance">
          <AppearanceChoices />
        </Card>

        <Card icon={Gift} title="New gifts">
          <div className="ns-row">
            <Clock3 size={18} aria-hidden="true" />
            <div>
              <label htmlFor="ns-expiry">
                <strong>Default expiry</strong>
              </label>
              <small id="ns-expiry-hint">
                How long a gift link from Create works. A Studio project starts at 7 days. You can change it on the gift; one you already started
                keeps its own.
              </small>
            </div>
            <div className="u-field u-compact">
              <div className="u-control">
                <select
                  id="ns-expiry"
                  aria-describedby="ns-expiry-hint"
                  value={preferences.expiryMinutes}
                  onChange={(e) => update({ expiryMinutes: Number(e.target.value) })}
                >
                  {expiryChoices.map(({ id, label }) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
          {/* A fact, not a setting: nothing returns by itself, and there was never anything to switch here. */}
          <div className="ns-row" data-testid="settings-unclaimed">
            <Undo2 size={18} aria-hidden="true" />
            <div>
              <strong>Unclaimed gifts</strong>
              <small>
                A gift that is not collected does not come back to you by itself. After its link expires, you take it back on the gift’s page in{' '}
                <Link to="/studio/projects">Studio projects</Link>.
              </small>
            </div>
          </div>
        </Card>

        <Card icon={MonitorSmartphone} title="This browser">
          <Choice
            label="Keep my default expiry in this browser"
            hint={
              persistent
                ? 'Your default expiry is still here after you close NovaGift.'
                : mayKeep
                  ? 'This browser refuses to store it, so the default expiry lasts for this visit only.'
                  : `The default expiry goes back to ${usual} when you close or reload NovaGift.`
            }
            value={mayKeep ? 'on' : 'off'}
            options={offOn}
            onChange={(keep) => {
              // The permission the consent notice calls "Functional"; its other choices stay as they are.
              consent.updatePreferences({ functional: keep === 'on' });
              consent.dismissBanner();
            }}
          />
          <p className="ns-also">
            It also keeps your profile&apos;s photo and name, and whether the navigation is folded; switched off, that photo and name are removed.
          </p>
          <button type="button" className="ns-row" aria-haspopup="dialog" onClick={() => setClearing(true)}>
            <Database size={18} aria-hidden="true" />
            <strong>Clear cached data</strong>
            <ChevronRight size={17} aria-hidden="true" />
          </button>
        </Card>

        <Card icon={Globe2} title="Network">
          <div className="ns-row" data-testid="settings-network">
            <div>
              <strong>{network.label}</strong>
              <small>
                The NovaGift server decides this, not this page.
                {network.kind !== 'mainnet' && ' Gifts here move test money, which has no real value.'}
              </small>
            </div>
          </div>
        </Card>
      </div>

      {clearing && (
        <Modal
          title="Clear cached data?"
          icon={Database}
          onClose={() => setClearing(false)}
          footer={
            <>
              <button type="button" className="np-cancel" onClick={() => setClearing(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="st-btn st-primary"
                onClick={() => {
                  setClearing(false);
                  clearRequestCache(queryClient);
                  addToast('Reading everything again.', 'info');
                }}
              >
                Clear cached data
              </button>
            </>
          }
        >
          <div className="ns-dialog">
            <p>NovaGift keeps what it has read from the server in this tab, so that pages open faster. This forgets it, and each page reads it again.</p>
            <p>A gift you have started, a payment on its way, your replies, your choices on this page and your wallet sign-in all stay.</p>
          </div>
        </Modal>
      )}
    </div>
  );
};
