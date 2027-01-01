import { useState } from 'react';
import { Menu, X } from 'lucide-react';
import * as Dialog from '@radix-ui/react-dialog';
import { useLocation } from 'react-router-dom';
import { useWallet } from '@/hooks/useWallet';
import { useWalletStore } from '@/stores/useWalletStore';
import { useNetworkName } from '@/hooks/useNetworkName';
import { useLocalProfile } from '@/lib/localProfile';
import { Face } from '@/components/profile/Face';
import { ProfileDialog } from '@/components/profile/ProfileDialog';
import { UnifiedHeaderPill } from '@/components/ui/UnifiedHeaderPill';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { useMotionPreference } from '@/components/gift/useMotionPreference';
import '@/components/ui/header/controls.css';
import { Brand } from './Brand';
import { PeopleNav } from './PeopleNav';
import { Sidebar } from './Sidebar';
import './shell.css';

export const Header = () => {
  const [open, setOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const { publicKey, connected, connecting, connect, disconnect } = useWallet();
  const wallet = connected && publicKey ? publicKey : '';
  // The profile is for the person at this wallet. An address that this browser only remembers from an earlier visit may be
  // somebody else's by now: nothing of it is read or shown until the wallet itself has confirmed the address.
  const owner = useWalletStore((s) => (s.connected && !s.accountUnconfirmed ? s.publicKey : ''));
  const { profile } = useLocalProfile(owner);
  const network = useNetworkName();
  const { pathname } = useLocation();
  // The control group's stylesheet lets a panel move in only when motion is on (the one motion setting).
  const motion = useMotionPreference('recipient').enabled;
  return (
    <header className="nova-header">
      <div className="nova-mobile">
        <Dialog.Root open={open} onOpenChange={setOpen}>
          <Dialog.Trigger className="nova-icon" aria-label="Open navigation">
            <Menu size={21} />
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="nova-scrim" />
            <Dialog.Content
              className="nova-drawer"
              aria-describedby={undefined}
              onEscapeKeyDown={(event) => {
                // The box of the search is open: this press is for it (ProjectSearch.tsx), the next one for the drawer.
                if ((event.target as Element).closest?.('.ng-search')?.querySelector('.ng-found:not([hidden])')) event.preventDefault();
              }}
            >
              <Dialog.Title className="sr-only">Navigation</Dialog.Title>
              <Dialog.Close className="nova-icon" aria-label="Close navigation">
                <X size={20} />
              </Dialog.Close>
              <Sidebar onNavigate={() => setOpen(false)} profile={owner ? { face: <Face profile={profile} />, open: () => setProfileOpen(true) } : undefined} />
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
        <Brand compact to="/home" />
      </div>
      <div className="nova-network">
        {/* The first thing on every page: no name before the server has said which it is. Its line is held meanwhile. */}
        {network.known ? (
          <>
            <span aria-hidden="true" />
            {network.label}
          </>
        ) : (
          '\u00a0'
        )}
      </div>
      <div className="nova-header-actions nh-controls" data-motion={motion}>
        <div className="nh-theme">
          <ThemeToggle />
        </div>
        <UnifiedHeaderPill
          wallet={wallet ? { publicKey: wallet, connected } : null}
          connecting={connecting}
          onConnect={connect}
          onDisconnect={disconnect}
          covered={open || (!!owner && profileOpen)}
          page={pathname}
        />
        {owner && (
          <button type="button" className="nh-me" aria-label="My profile" title={profile.name || 'My profile'} aria-haspopup="dialog" onClick={() => setProfileOpen(true)}>
            <Face profile={profile} />
          </button>
        )}
      </div>
      <PeopleNav />
      {owner && profileOpen && (
        <ProfileDialog
          wallet={owner}
          onClose={() => setProfileOpen(false)}
          onLeave={() => {
            setProfileOpen(false);
            setOpen(false);
          }}
        />
      )}
    </header>
  );
};
