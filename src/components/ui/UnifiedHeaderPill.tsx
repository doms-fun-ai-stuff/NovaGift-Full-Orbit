import { headerSignInError } from '@/lib/identitySignIn';
import { useState, useEffect, useRef } from 'react';
import { formatDateTime } from '@/lib/formatTime';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Bell, CheckCheck, Wallet } from 'lucide-react';
import { useBalances } from '@/hooks/useBalances';
import { useNotifications } from '@/hooks/useNotifications';
import { useUnlockAlerts } from '@/hooks/useUnlockAlerts';
import { usePrices } from '@/hooks/usePrices';
import { isUsable } from '@/api/prices.api';
import { formatPrice } from '@/lib/decimal';
import { priceSymbolOf, priceSymbolsFor } from '@/lib/marketHoldings';
import { useAppSettings } from '@/hooks/useAppSettings';
import { MarketPrices } from './MarketPrices';
import { NoticeSign } from './header/NoticeSign';
import { WalletControl } from './header/WalletControl';
import { WalletPanel } from './header/WalletPanel';
import './notifications.css';
import { useContractTokenHoldings } from '@/hooks/useContractTokenHoldings';
import { useTheme } from '@/contexts/ThemeContext.helpers';
import { useToast } from '@/hooks/useToast.helpers';
import AuraPointsChip, { AuraDetail } from './AuraPointsChip';
import StudioInsightsCard from '@/components/studio/StudioInsightsCard';
import { isThankYou } from '@/api/thanks.api';
import { ThankYouDetailDialog } from '@/components/thanks/ThankYouDetailDialog';
import { SIGNED_OUT_ELSEWHERE, useSignedOutElsewhere } from '@/lib/walletScope';

interface UnifiedHeaderPillProps {
  wallet: { publicKey: string; connected: boolean } | null;
  connecting?: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  /** The menu or a dialog of the header lies over the page: no panel stays open above it. */
  covered?: boolean;
  /** The address that is open. A panel belongs to the page it was opened on and closes when another one comes. */
  page?: string;
}

/** How many notifications the bell's panel lists. */
const BELL_ROWS = 5;

export const UnifiedHeaderPill = ({
  wallet,
  connecting,
  onConnect,
  onDisconnect,
  covered = false,
  page,
}: UnifiedHeaderPillProps) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [activeSection, setActiveSection] = useState<'prices' | 'balance' | 'notifications' | 'aura' | null>(
    null
  );
  const [pillPosition, setPillPosition] = useState({
    top: 0,
    left: 0,
    panelWidth: 0,
    panelMaxH: 520,
  });

  const pillRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const scheduledRef = useRef<boolean>(false);
  // The bell and its panel. The panel is attached at the end of the page, so without help a keyboard
  // user would Tab through every control of the page to reach it: focus moves into it when it opens.
  const bellRef = useRef<HTMLButtonElement>(null);
  const bellPanelRef = useRef<HTMLDivElement>(null);
  // "My wallet" and the button that opens it, for the same reason.
  const balanceRef = useRef<HTMLButtonElement>(null);
  const walletPanelRef = useRef<HTMLElement>(null);

  // Hooks
  const { theme } = useTheme();
  const { addToast } = useToast();
  const {
    xlm,
    balances,
    loading: balanceLoading,
    err: balanceError,
    unfunded,
    reload,
  } = useBalances(wallet?.publicKey || null);
  // The bell belongs to the signed-in wallet: the hook follows the wallet and the session, and says when there
  // is no session to read with (which is not the same as having no notifications).
  const { summary, markAsRead, markAllAsRead, refetch, access = 'signed-in', ready: bellReady = true, error: bellError = null, signIn: signInForBell } = useNotifications(wallet?.publicKey ?? null);
  const bellSignedOut = access !== 'signed-in';
  const unlockAlerts = useUnlockAlerts(wallet?.publicKey ?? null, summary.recentNotifications, markAsRead);
  const newest = summary.recentNotifications.slice(0, BELL_ROWS);
  // Not "older": the server reads the rows and then counts, and between the two more can arrive.
  const moreUnread = summary.totalUnread - newest.filter((notification) => !notification.read).length;
  // This tab lost its wallet because another tab signed out or changed wallet: the signed-out panel says so.
  const signedOutElsewhere = useSignedOutElsewhere() && !wallet;
  const [bellSigningIn, setBellSigningIn] = useState(false);
  const [bellSignInError, setBellSignInError] = useState<string | null>(null);
  // The app's ordinary sign-in, started by the person's own press (a real wallet shows its approval here, never from a poll).
  const signInToBell = async () => {
    setBellSigningIn(true);
    setBellSignInError(null);
    try {
      await signInForBell?.();
    } catch (error) {
      setBellSignInError(headerSignInError(error)); // said in the bell itself, where the person is looking
    } finally {
      setBellSigningIn(false);
    }
  };
  // The thank-you item being read (its private detail is fetched and held by ThankYouDetailDialog alone).
  const [thankYouId, setThankYouId] = useState<string | null>(null);
  const thankYouOpen = useRef(false);
  thankYouOpen.current = thankYouId !== null;
  // Prices for what the wallet holds (XLM alone when signed out), refreshed about once a minute only while
  // the Market prices panel is open and the tab is visible.
  const heldBalances = wallet && !balanceError ? balances : [];
  const pricesOpen = isExpanded && activeSection === 'prices';
  // The simulator's own USDC (named in the public settings) is priced like Circle's.
  const settings = useAppSettings();
  const usdcIssuer = settings.usdc?.issuer ?? null;
  // Every line that is shown, also one at zero.
  const prices = usePrices(priceSymbolsFor(heldBalances.map(({ code, issuer }) => ({ priceSymbol: priceSymbolOf(code, issuer, usdcIssuer) }))), { live: pricesOpen });
  const market = { ...prices, network: prices.network ?? settings.network };
  // Soroban tokens such as XTAR, read through the Soroban RPC only with swaps on (not in the simulator).
  const contractTokens = useContractTokenHoldings(wallet?.publicKey ?? null, { live: pricesOpen });

  // Close menus when clicking outside (handles portaled panel)
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      // Use composedPath for portaled elements, fallback to contains
      const path = event.composedPath?.() || [];
      const clickedPill =
        path.includes(pillRef.current as EventTarget) ||
        pillRef.current?.contains(event.target as Node);
      const clickedPanel =
        path.includes(panelRef.current as EventTarget) ||
        panelRef.current?.contains(event.target as Node);

      if (!clickedPill && !clickedPanel) {
        setIsExpanded(false);
        setActiveSection(null);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    const close = (event: KeyboardEvent) => {
      // An open thank-you is on top: Escape closes that alone, and the person is back in the list they opened it from.
      // The dialog handles the key first and marks it handled (defaultPrevented); in a browser React has already
      // re-rendered by the time this listener runs, so the ref alone would say "nothing is open".
      if (event.key === 'Escape' && !event.defaultPrevented && !thankYouOpen.current) {
        // Closing removes the panel: focus that was inside the bell's panel goes back to the bell, not nowhere.
        if (bellPanelRef.current?.contains(document.activeElement)) bellRef.current?.focus();
        if (walletPanelRef.current?.contains(document.activeElement)) balanceRef.current?.focus();
        setIsExpanded(false);
        setActiveSection(null);
      }
    };
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', close);
    };
  }, []);

  useEffect(() => {
    setIsExpanded(false);
    setActiveSection(null);
  }, [covered, page]);

  // Update pill position when expanding
  const updatePillPosition = () => {
    if (!pillRef.current) return;

    const rect = pillRef.current.getBoundingClientRect();

    // Use visualViewport when available for accurate mobile viewport
    const viewportW = window.visualViewport?.width ?? window.innerWidth;
    const viewportH = window.visualViewport?.height ?? window.innerHeight;

    // Guard ultra-narrow widths: allow panel to shrink to fit viewport
    const maxPanelWidth = Math.min(500, viewportW - 32);
    const panelWidth = Math.max(240, Math.min(maxPanelWidth, 500)); // 240-500px range
    const panelMaxH = Math.min(520, Math.max(rect.top - 32, viewportH - rect.bottom - 32));

    // Compute viewport coordinates, prefer right-aligned anchor
    const desiredLeft = rect.right - panelWidth;
    const left = Math.min(Math.max(16, desiredLeft), viewportW - panelWidth - 16);

    // Decide vertical position in viewport: flip to top if insufficient space below
    const spaceBelow = viewportH - rect.bottom - 16;
    const spaceAbove = rect.top - 16;
    const shouldFlip = spaceBelow < panelMaxH && spaceAbove > spaceBelow;
    const top = shouldFlip ? Math.max(16, rect.top - 16 - panelMaxH) : rect.bottom + 16;

    // Panel is portaled to body, so use viewport coordinates directly
    setPillPosition({
      top,
      left,
      panelWidth,
      panelMaxH,
    });
  };

  const toggleSection = (section: 'prices' | 'balance' | 'notifications' | 'aura') => {
    if (activeSection === section) {
      setIsExpanded(false);
      setActiveSection(null);
    } else {
      updatePillPosition();
      setIsExpanded(true);
      setActiveSection(section);
      // What the wallet holds may have changed since the page was opened, by a gift sent from it.
      if (section === 'balance' && wallet) void reload?.();
    }
  };

  const bellOpen = isExpanded && activeSection === 'notifications';
  useEffect(() => {
    if (bellOpen) bellPanelRef.current?.focus({ preventScroll: true });
  }, [bellOpen]);
  const walletOpen = isExpanded && activeSection === 'balance';
  useEffect(() => {
    if (walletOpen) walletPanelRef.current?.focus({ preventScroll: true });
  }, [walletOpen]);

  // Update position on window resize and scroll (throttled with rAF)
  useEffect(() => {
    if (!isExpanded) return;

    const handleRepositionThrottled = () => {
      if (scheduledRef.current) return;
      scheduledRef.current = true;
      requestAnimationFrame(() => {
        scheduledRef.current = false;
        updatePillPosition();
      });
    };

    // Find nearest scrollable ancestor for scroll detection
    let scrollableAncestor: HTMLElement | null = null;
    if (pillRef.current) {
      let el = pillRef.current.parentElement;
      while (el) {
        const overflowY = window.getComputedStyle(el).overflowY;
        if (overflowY === 'auto' || overflowY === 'scroll') {
          scrollableAncestor = el;
          break;
        }
        el = el.parentElement;
      }
    }

    window.addEventListener('resize', handleRepositionThrottled);
    window.addEventListener('scroll', handleRepositionThrottled, { capture: true });
    window.visualViewport?.addEventListener('resize', handleRepositionThrottled);
    window.visualViewport?.addEventListener('scroll', handleRepositionThrottled);
    scrollableAncestor?.addEventListener('scroll', handleRepositionThrottled);

    return () => {
      window.removeEventListener('resize', handleRepositionThrottled);
      window.removeEventListener('scroll', handleRepositionThrottled, { capture: true });
      window.visualViewport?.removeEventListener('resize', handleRepositionThrottled);
      window.visualViewport?.removeEventListener('scroll', handleRepositionThrottled);
      scrollableAncestor?.removeEventListener('scroll', handleRepositionThrottled);
    };
  }, [isExpanded]);

  // The collapsed pill shows the XLM reference price only with its source; anything else reads unavailable.
  const xlmPrice = market.priceOf('XLM');
  const priceText = market.isLoading ? '…' : isUsable(xlmPrice) ? formatPrice(xlmPrice.priceUsd) : '—';
  const sourceLabel = market.isLoading
    ? ''
    : !isUsable(xlmPrice)
      ? 'unavailable'
      : xlmPrice.stale
        ? 'stale'
        : xlmPrice.source === 'simulated'
          ? 'simulated'
          : 'market';
  // It is the market's price, not the rate of a swap or a gift here. The room is small: the whole of it is in the title and the name.
  const isMarket = sourceLabel === 'market';
  const copyAddress = async () => {
    if (!wallet) return;
    try {
      await navigator.clipboard.writeText(wallet.publicKey);
      addToast('Address copied', 'success');
    } catch {
      addToast('Could not copy address', 'warning');
    }
  };

  return (
    <div className="relative" ref={pillRef}>
      <div className="nova-wallet">
        <button
          type="button"
          className="nova-price"
          data-long={priceText.length > 7}
          aria-expanded={activeSection === 'prices'}
          aria-label={`XLM price, ${priceText}${isMarket ? ', market price, for information' : ` ${sourceLabel}`}`}
          title={isMarket ? 'Market price, for information' : undefined}
          onClick={() => toggleSection('prices')}
        >
          <span className="nova-signal">XLM</span>
          <b>{priceText}</b>
          {sourceLabel && <small>{sourceLabel}</small>}
        </button>
        <AuraPointsChip onConnect={onConnect} open={activeSection === 'aura'} onToggle={() => toggleSection('aura')} />
        <button
          ref={balanceRef}
          type="button"
          className="nova-balance"
          aria-label="Balance"
          onClick={() => toggleSection('balance')}
          aria-expanded={activeSection === 'balance'}
        >
          <span className="nova-signal">Balance</span>
          <span aria-hidden="true">•••</span>
          <Wallet size={18} aria-hidden="true" />
        </button>
        <button
          ref={bellRef}
          type="button"
          className="nova-alerts"
          aria-label={bellSignedOut ? 'Notifications, signed out' : !bellReady ? `Notifications, ${bellError ? 'not loaded' : 'checking'}` : `Notifications, ${summary.totalUnread} unread`}
          data-access={access}
          onClick={() => toggleSection('notifications')}
          aria-expanded={activeSection === 'notifications'}
        >
          <Bell size={17} aria-hidden="true" />
          {bellSignedOut ? (
            // A connected wallet with no session: something may be waiting, and the bell cannot know. A hollow mark, not a count.
            wallet && <span aria-hidden="true" data-testid="bell-signed-out-mark" className="absolute right-[-2px] top-0 h-2.5 w-2.5 rounded-full border-2 border-amber-500" />
          ) : summary.totalUnread > 0 ? (
            <sup>{summary.totalUnread > 9 ? '9+' : summary.totalUnread}</sup>
          ) : (
            summary.pendingEnvelopes > 0 && <span className="nova-pending" />
          )}
        </button>
        <WalletControl
          wallet={wallet}
          connecting={connecting}
          onPress={() => {
            setActiveSection(null);
            setIsExpanded(false);
            if (wallet) onDisconnect();
            else onConnect();
          }}
          onCopy={copyAddress}
        />
      </div>

      {/* Expanded Details Panel - Portaled to body */}
      {isExpanded &&
        activeSection &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={panelRef}
            className={`nh-menu fixed backdrop-blur-xl border rounded-xl z-[9999] p-6 shadow-2xl ${
              theme === 'dark'
                ? 'bg-gradient-to-br from-black/95 via-gray-900/95 to-black/95 border-amber-500/30'
                : 'bg-gradient-to-br from-white/95 via-gray-50/95 to-white/95 border-amber-500/20'
            }`}
            style={{
              top: pillPosition.top,
              left: pillPosition.left,
              width: pillPosition.panelWidth,
              maxHeight: pillPosition.panelMaxH,
              overflowY: 'auto',
            }}
          >
            <div
              className={`absolute inset-0 pointer-events-none ${
                theme === 'dark'
                  ? 'bg-gradient-to-r from-amber-500/5 via-transparent to-amber-500/5'
                  : 'bg-gradient-to-r from-amber-500/3 via-transparent to-amber-500/3'
              }`}
            ></div>

            {activeSection === 'prices' && (
              <div className="relative space-y-4">
                <div className="flex items-center gap-3">
                  <div
                    className={`w-3 h-3 rounded-full ${
                      theme === 'dark'
                        ? 'bg-gradient-to-r from-cyan-400 to-blue-400'
                        : 'bg-gradient-to-r from-cyan-500 to-blue-500'
                    }`}
                  ></div>
                  <h3
                    className={`text-lg font-bold bg-gradient-to-r from-cyan-300 to-blue-300 bg-clip-text text-transparent ${
                      theme === 'dark' ? 'from-cyan-300 to-blue-300' : 'from-cyan-600 to-blue-600'
                    }`}
                  >
                    Market prices
                  </h3>
                </div>
                <MarketPrices
                  market={market}
                  wallet={wallet}
                  xlm={xlm}
                  balances={balances}
                  contractTokens={contractTokens}
                  usdcIssuer={usdcIssuer}
                  balanceLoading={balanceLoading}
                  balanceError={balanceError}
                  connecting={connecting}
                  onConnect={() => {
                    setActiveSection(null);
                    setIsExpanded(false);
                    onConnect();
                  }}
                />
                <AuraDetail />
              </div>
            )}

            {activeSection === 'balance' && !wallet && (
              <div className="relative space-y-3">
                <p>Connect your wallet to see your balances.</p>
                <button
                  className="nova-copy"
                  type="button"
                  disabled={connecting}
                  onClick={() => {
                    setActiveSection(null);
                    setIsExpanded(false);
                    onConnect();
                  }}
                >
                  {connecting ? 'Connecting…' : 'Connect wallet'}
                </button>
              </div>
            )}
            {activeSection === 'balance' && wallet && (
              <WalletPanel
                ref={walletPanelRef}
                address={wallet.publicKey}
                xlm={xlm}
                balances={balances}
                loading={balanceLoading}
                failed={!!balanceError}
                unfunded={!!unfunded}
                market={market}
                usdcIssuer={usdcIssuer}
                onRetry={() => void reload()}
                onCopy={copyAddress}
                onClose={() => {
                  setActiveSection(null);
                  setIsExpanded(false);
                }}
                onDisconnect={() => {
                  setActiveSection(null);
                  setIsExpanded(false);
                  onDisconnect();
                }}
              />
            )}

            {activeSection === 'aura' && (
              <StudioInsightsCard
                onConnect={onConnect}
                close={() => {
                  setActiveSection(null);
                  setIsExpanded(false);
                }}
              />
            )}

            {activeSection === 'notifications' && (
              // In the colours of the panel's frame (header/controls.css); the rules are in notifications.css. The browser
              // journeys find this list by max-h-80: the class stays, and the panel around it sets the height.
              <div ref={bellPanelRef} role="region" aria-label="Notifications" tabIndex={-1} className="nh-notices max-h-80">
                <div className="nh-heading">
                  <h3>Notifications</h3>
                  {!bellSignedOut && summary.totalUnread > 0 && (
                    <button
                      type="button"
                      className="nh-mark"
                      onClick={() => {
                        void markAllAsRead();
                        unlockAlerts.rememberUnread();
                      }}
                    >
                      <CheckCheck size={16} aria-hidden="true" />
                      Mark all read
                    </button>
                  )}
                </div>

                {bellSignedOut ? (
                  // No session: say so. "No notifications yet" would be a claim nobody can make for someone signed out.
                  <div data-testid="bell-signed-out">
                    {access === 'signing-in' ? (
                      <p role="status">Signing in…</p>
                    ) : (
                      <>
                        <p className="nh-lead">You are signed out.</p>
                        {signedOutElsewhere && <p data-testid="bell-signed-out-why">{SIGNED_OUT_ELSEWHERE}</p>}
                        <p>Notifications, such as a thank-you for a gift you sent, are shown only to the wallet they belong to.</p>
                        <button type="button" data-testid="bell-sign-in" className="nh-primary" disabled={bellSigningIn} onClick={signInToBell}>
                          {bellSigningIn ? 'Signing in…' : 'Sign in to see notifications'}
                        </button>
                        {bellSignInError && (
                          <p role="alert" className="nh-refused">
                            {bellSignInError}
                          </p>
                        )}
                      </>
                    )}
                  </div>
                ) : !bellReady ? (
                  // Signed in, and the server has not answered for this session yet: nothing is known, so nothing is claimed.
                  <p data-testid="bell-checking" role="status">
                    {bellError ? 'Notifications could not be loaded. They are read again every 30 seconds.' : 'Checking for notifications…'}
                  </p>
                ) : summary.recentNotifications.length === 0 ? (
                  <>
                    <p className="nh-lead">No notifications yet</p>
                    <p>Your updates will appear here</p>
                  </>
                ) : (
                  newest.map((notification) => (
                    // A real button: reachable with Tab, opened with Enter or Space, announced with its text.
                    <button
                      type="button"
                      key={notification.id}
                      data-testid="bell-item"
                      className="nh-notice"
                      onClick={() => {
                        if (isThankYou(notification)) return setThankYouId(notification.id);
                        markAsRead(notification.id);
                        if (unlockAlerts.openDesign(notification)) {
                          setIsExpanded(false);
                          setActiveSection(null);
                        }
                      }}
                    >
                      <NoticeSign notification={notification} />
                      <span>
                        <b>{notification.title}</b>
                        {!notification.read && (
                          <span className="nh-dot">
                            <span className="sr-only">unread</span>
                          </span>
                        )}
                        <small>{notification.message}</small>
                        {/* When it arrived: several thank-yous are otherwise identical lines. */}
                        {notification.timestamp > 0 && (
                          <time dateTime={new Date(notification.timestamp).toISOString()}>
                            {formatDateTime(new Date(notification.timestamp).toISOString())}
                          </time>
                        )}
                        {notification.amountUsd && <small className="nh-amount">${notification.amountUsd.toFixed(2)}</small>}
                      </span>
                    </button>
                  ))
                )}
                {/* Many guests can thank within minutes: the five rows never stand for all of them without a word. */}
                {!bellSignedOut && bellReady && newest.length === BELL_ROWS && (summary.recentNotifications.length > BELL_ROWS || moreUnread > 0) && (
                  <p data-testid="bell-more">
                    These are the {BELL_ROWS} newest.
                    {moreUnread > 0 && ` ${moreUnread} more ${moreUnread === 1 ? 'is' : 'are'} unread.`}
                  </p>
                )}
                {/* The bell lists the five newest notifications of any kind; every thank-you stays reachable from here. */}
                {!bellSignedOut && (
                  <div className="nh-foot">
                    <Link
                      to="/activity#thank-yous"
                      data-testid="bell-all-thank-yous"
                      className="nh-read"
                      onClick={() => {
                        setIsExpanded(false);
                        setActiveSection(null);
                      }}
                    >
                      All thank-yous
                    </Link>
                  </div>
                )}
              </div>
            )}
          </div>,
          document.body
        )}
      <ThankYouDetailDialog
        notificationId={thankYouId}
        wallet={wallet?.publicKey ?? null}
        onClose={() => setThankYouId(null)}
        onOpened={refetch}
        returnFocus={() => bellRef.current}
      />
    </div>
  );
};
