/**
 * Developer-only pages. App.tsx calls these only when import.meta.env.DEV is
 * true, so a production build drops this module and every page it loads (the
 * lazy() calls are marked pure so the bundler can remove them when unused).
 */
import React, { Suspense } from 'react';
import { Route } from 'react-router-dom';

const GiftFixture = /* @__PURE__ */ React.lazy(() => import('@/pages/GiftFixture'));
const DebugHome = /* @__PURE__ */ React.lazy(() =>
  import('@/pages/debug/DebugHome').then((m) => ({ default: m.DebugHome }))
);
const TickerTest = /* @__PURE__ */ React.lazy(() => import('@/pages/TickerTest'));
const StudioFlowTester = /* @__PURE__ */ React.lazy(() => import('@/pages/debug/StudioFlowTester'));

/** The gift preview fixture at /dev/gift (outside the layout). */
export function devFixtureRoutes() {
  return (
    <Route
      path="/dev/gift"
      element={
        <Suspense fallback={<p>Loading preview…</p>}>
          <GiftFixture />
        </Suspense>
      }
    />
  );
}

/** The /debug pages (inside the layout), only with VITE_ENABLE_DEBUG=true. */
export function debugRoutes() {
  return (
    <>
      <Route
        path="debug"
        element={
          <Suspense fallback={<div className="p-8">Loading debug tools...</div>}>
            <DebugHome />
          </Suspense>
        }
      />
      <Route
        path="debug/ticker"
        element={
          <Suspense fallback={<div className="p-8">Loading ticker test...</div>}>
            <TickerTest />
          </Suspense>
        }
      />
      <Route
        path="debug/studio"
        element={
          <Suspense fallback={<div className="p-8">Loading studio flow tester...</div>}>
            <StudioFlowTester />
          </Suspense>
        }
      />
    </>
  );
}
