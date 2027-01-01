import React, { Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { ConsentProvider } from '@/contexts/ConsentContext';
import { PreferencesProvider } from '@/contexts/PreferencesContext';
import { ToastProvider } from '@/hooks/useToast';
import { Toast } from '@/components/ui/Toast';
import { ConsentBanner } from '@/components/ConsentBanner';
import { AppLayout } from '@/components/layout/AppLayout';
import { Create } from '@/pages/Create';
import { Open } from '@/pages/Open';
import Overview from '@/pages/Overview';
import { Activity } from '@/pages/Activity';
import { Settings } from '@/pages/Settings';
import { Projects } from '@/pages/Projects';
import { ProjectDetail } from '@/pages/ProjectDetail';
import ProjectsIndex from '@/pages/studio/projects/ProjectsIndex';
import ProjectDetailsPage from '@/pages/studio/projects/ProjectDetails';
import ContactsPage from '@/pages/ContactsPage';
import { QrClaimPage } from '@/pages/QrClaimPage';
import { ClaimPassPage } from '@/pages/ClaimPassPage';
import { BoundGiftPage } from '@/pages/BoundGiftPage';
import SkinStudioRoute from '@/components/SkinStudio/SkinStudioRoute';
import Guide from '@/pages/Guide';
import NotFound from '@/pages/NotFound';
import { StudioSignIn } from '@/components/StudioSignIn';
import { ThankYouClosedNotice } from '@/components/thanks/ThankYouClosedNotice';
import { debugRoutes, devFixtureRoutes } from '@/debugRoutes';
import { onWalletScopeReset, useWalletScope } from '@/lib/walletScope';
import { dropWalletQueries } from '@/lib/walletScopeCache';
import { onSessionLost } from '@/lib/session';
import { QUERY_DEFAULTS } from '@/lib/queryDefaults';

// Ticket only events (review flag): the host pages and the guest ticket page exist only with VITE_TICKET_EVENTS=true.
const TICKET_EVENTS = import.meta.env.VITE_TICKET_EVENTS === 'true';
const TicketEventsPage = TICKET_EVENTS ? React.lazy(() => import('@/pages/tickets/TicketEventsPage')) : null;
const TicketEventPage = TICKET_EVENTS ? React.lazy(() => import('@/pages/tickets/TicketEventPage')) : null;
const PassWalletPage = TICKET_EVENTS ? React.lazy(() => import('@/pages/tickets/pass/PassWalletPage')) : null;
const GuestTicketPage = TICKET_EVENTS ? React.lazy(() => import('@/pages/tickets/GuestTicketPage')) : null;
const LiveEventPage = TICKET_EVENTS ? React.lazy(() => import('@/pages/tickets/LiveEventPage')) : null;
const DoorPage = TICKET_EVENTS ? React.lazy(() => import('@/pages/tickets/DoorPage')) : null;
const Welcome = React.lazy(() => import('@/pages/welcome/Welcome'));
const Home = React.lazy(() => import('@/pages/home/Home'));
const Verify = React.lazy(() => import('@/pages/verify/Verify'));
const ticketFallback = (
  <p role="status" className="p-6 text-slate-500">
    Loading…
  </p>
);

// Soroswap swaps on Testnet: the page and its route exist only with VITE_SOROSWAP_SWAP=true.
const SwapPage =
  import.meta.env.VITE_SOROSWAP_SWAP === 'true' ? React.lazy(() => import('@/pages/Swap')) : null;

const BlendCollection = React.lazy(() => import('@/pages/blends/BlendCollection'));

// Create a React Query client
const queryClient = new QueryClient({ defaultOptions: { queries: QUERY_DEFAULTS } });

// Another wallet (or none) took over this tab: nothing cached for the previous one may be shown or filled in late.
onWalletScopeReset(() => dropWalletQueries(queryClient));
// The session ended while its wallet stayed (expired, refused by the server, removed in another tab): what was
// loaded with it is not kept either. The pages themselves follow the session (useStudioAuthBootstrap).
onSessionLost(() => dropWalletQueries(queryClient));

function App() {
  // Changes when the wallet does; as the key of the layout below it mounts every page of the wallet afresh for
  // the new one. The guest's pages (an emailed gift link, a QR ticket) are outside it: they hold nothing loaded
  // with a wallet session, and what a guest typed there (an address, a thank-you) must survive a wallet change.
  const walletScope = useWalletScope();
  try {
    return (
      <QueryClientProvider client={queryClient}>
        <ConsentProvider>
          <ThemeProvider>
            <ToastProvider>
              {/* The device's preferences. Above the router, so every route has them, and under the notices,
                  which is where a failed save is reported. Not keyed by the wallet: they belong to the device. */}
              <PreferencesProvider>
                <BrowserRouter>
                  <Routes>
                    {/* Public claim routes (no layout); not remounted on a wallet change */}
                    {import.meta.env.DEV && devFixtureRoutes()}
                    <Route path="/" element={<Suspense fallback={ticketFallback}><Welcome /></Suspense>} />
                    <Route path="/welcome" element={<Suspense fallback={ticketFallback}><Welcome /></Suspense>} />
                    <Route path="/qr-claim" element={<QrClaimPage />} />
                    <Route path="/claim-pass/:token" element={<ClaimPassPage />} />
                    {/* A gift to a wallet. Unlike the two above it shows what a wallet session read, so it keys itself
                        by the wallet scope (BoundGiftPage) and its requests are dropped with the wallet's (walletScopeCache). */}
                    <Route path="/gift/:locator" element={<BoundGiftPage />} />
                    {/* A guest's private ticket page: standalone, no app layout or wallet. */}
                    {DoorPage && (
                      <Route path="/door" element={<Suspense fallback={ticketFallback}><DoorPage /></Suspense>} />
                    )}
                    {LiveEventPage && (
                      <Route path="/studio/events/:id/live" element={
                        <Suspense fallback={ticketFallback}><LiveEventPage /></Suspense>
                      } />
                    )}
                    {PassWalletPage && (
                      <Route path="/passes" element={<Suspense fallback={ticketFallback}><PassWalletPage /></Suspense>} />
                    )}
                    {GuestTicketPage && (
                      <Route
                        path="/ticket"
                        element={
                          <Suspense fallback={ticketFallback}>
                            <GuestTicketPage />
                          </Suspense>
                        }
                      />
                    )}

                    <Route path="/" element={<AppLayout key={walletScope} />}>
                      {/* The gift builder runs the sign-in step itself (Create.tsx). */}
                      <Route path="create" element={<Create />} />
                      <Route path="home" element={<Suspense fallback={ticketFallback}><Home /></Suspense>} />
                      <Route path="verify" element={<Suspense fallback={ticketFallback}><Verify /></Suspense>} />
                      <Route path="overview" element={<Overview />} />
                      <Route path="open" element={<Open />} />
                      <Route path="activity" element={<Activity />} />
                      {SwapPage && (
                        <Route
                          path="swap"
                          element={
                            <Suspense fallback={<p role="status">Loading swap…</p>}>
                              <SwapPage />
                            </Suspense>
                          }
                        />
                      )}
                      {/* "Studio" (breadcrumbs, Guide) means Studio projects; Gift Studio lives at /skins. */}
                      <Route path="studio" element={<Navigate to="/studio/projects" replace />} />
                      {/* Older project pages (/projects), kept so existing links still open */}
                      <Route path="projects" element={<Projects />} />
                      <Route path="projects/:id" element={<ProjectDetail />} />
                      <Route path="contacts" element={<ContactsPage />} />

                      {/* New Studio Projects module */}
                      <Route path="studio/projects" element={<ProjectsIndex />} />
                      <Route path="studio/projects/:id" element={<ProjectDetailsPage />} />
                      {/* Ticket only events: invitations, RSVPs and QR tickets, kept apart from gift projects. */}
                      {TicketEventsPage && (
                        <Route
                          path="studio/events"
                          element={
                            <Suspense fallback={ticketFallback}>
                              <TicketEventsPage />
                            </Suspense>
                          }
                        />
                      )}
                      {TicketEventPage && (
                        <Route
                          path="studio/events/:id"
                          element={
                            <Suspense fallback={ticketFallback}>
                              <TicketEventPage />
                            </Suspense>
                          }
                        />
                      )}
                      {/* The old Studio Activity page only listed personal envelopes, the same as /activity. */}
                      <Route path="studio/activity" element={<Navigate to="/activity" replace />} />

                      {/* Studio sub-pages */}
                      <Route
                        path="skins"
                        element={
                          <>
                            <StudioSignIn />
                            <SkinStudioRoute />
                          </>
                        }
                      />

                      <Route path="blends" element={
                        <Suspense fallback={<p role="status">Loading Blend Collection…</p>}>
                          <BlendCollection />
                        </Suspense>
                      } />
                      <Route path="settings" element={<Settings />} />
                      <Route path="guide" element={<Guide />} />

                      {/* Debug pages: development only, with VITE_ENABLE_DEBUG=true; absent from production builds. */}
                      {import.meta.env.DEV && import.meta.env.VITE_ENABLE_DEBUG === 'true' && debugRoutes()}
                      {/* Anything else, including /swap and /debug when they are switched off. */}
                      <Route path="*" element={<NotFound />} />
                    </Route>
                  </Routes>
                  {/* Outside the pages: it explains a thank-you that closed because the pages were mounted afresh. */}
                  <ThankYouClosedNotice />
                  <Toast />
                  <ConsentBanner />
                </BrowserRouter>
              </PreferencesProvider>
            </ToastProvider>
          </ThemeProvider>
        </ConsentProvider>
      </QueryClientProvider>
    );
  } catch (error) {
    console.error('NovaGift App: Error during initialization:', error);
    return <div style={{ padding: '20px', color: 'red' }}>Error loading app: {String(error)}</div>;
  }
}

export default App;
