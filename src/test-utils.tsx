import React, { ReactElement } from 'react';
import { render, renderHook, RenderOptions, RenderHookOptions } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, MemoryRouterProps } from 'react-router-dom';
import { PreferencesProvider } from '@/contexts/PreferencesContext';
import { ToastProvider } from '@/hooks/useToast';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { ConsentProvider } from '@/contexts/ConsentContext';
import { vi } from 'vitest';

// Create a new QueryClient for each test to ensure isolation
function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false, // Turn off retries for tests
        gcTime: 0, // Don't cache between tests
        staleTime: 0,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

// Extended render options
interface CustomRenderOptions extends Omit<RenderOptions, 'wrapper'> {
  routerProps?: MemoryRouterProps;
  queryClient?: QueryClient;
  withRouter?: boolean; // Allow skipping router wrapper for components that have their own
}

// Provider wrapper component
// eslint-disable-next-line react-refresh/only-export-components -- Test utility file, not a component module
function AllTheProviders({
  children,
  routerProps = {},
  queryClient = makeQueryClient(),
  withRouter = true,
}: {
  children: React.ReactNode;
  routerProps?: MemoryRouterProps;
  queryClient?: QueryClient;
  withRouter?: boolean;
}) {
  const content = withRouter ? <MemoryRouter {...routerProps}>{children}</MemoryRouter> : children;

  return (
    <QueryClientProvider client={queryClient}>
      <ConsentProvider>
        <ThemeProvider>
          <ToastProvider>
            <PreferencesProvider>{content}</PreferencesProvider>
          </ToastProvider>
        </ThemeProvider>
      </ConsentProvider>
    </QueryClientProvider>
  );
}

// Custom render function
function customRender(
  ui: ReactElement,
  {
    routerProps = {},
    queryClient = makeQueryClient(),
    withRouter = true,
    ...renderOptions
  }: CustomRenderOptions = {}
) {
  return render(ui, {
    wrapper: ({ children }) => (
      <AllTheProviders routerProps={routerProps} queryClient={queryClient} withRouter={withRouter}>
        {children}
      </AllTheProviders>
    ),
    ...renderOptions,
  });
}

// Custom renderHook function
function customRenderHook<TProps, TResult>(
  render: (props: TProps) => TResult,
  {
    routerProps = {},
    queryClient = makeQueryClient(),
    withRouter = true,
    ...renderOptions
  }: RenderHookOptions<TProps> & {
    routerProps?: MemoryRouterProps;
    queryClient?: QueryClient;
    withRouter?: boolean;
  } = {}
) {
  return renderHook(render, {
    wrapper: ({ children }) => (
      <AllTheProviders routerProps={routerProps} queryClient={queryClient} withRouter={withRouter}>
        {children}
      </AllTheProviders>
    ),
    ...renderOptions,
  });
}

// Export everything from React Testing Library
// eslint-disable-next-line react-refresh/only-export-components -- Re-exporting testing utilities, not components
export * from '@testing-library/react';

// Override the default render with our custom one
export { customRender as render, customRenderHook as renderHook };

// Export utilities
export { makeQueryClient };

// Helper to wait for async operations in tests
export const waitForLoadingToFinish = () => new Promise((resolve) => setTimeout(resolve, 0));

// Mock toast function for tests
export const mockToast = vi.fn();

// Helper to setup common mocks
export const setupCommonMocks = () => {
  // Mock window.matchMedia if not already mocked
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  }

  // Mock IntersectionObserver if not already mocked
  if (!window.IntersectionObserver) {
    window.IntersectionObserver = vi.fn().mockImplementation(() => ({
      observe: vi.fn(),
      unobserve: vi.fn(),
      disconnect: vi.fn(),
      takeRecords: vi.fn(),
    })) as any; // eslint-disable-line @typescript-eslint/no-explicit-any -- Type assertion needed for window.IntersectionObserver mock
  }

  return {
    matchMedia: window.matchMedia,
    IntersectionObserver: window.IntersectionObserver,
  };
};

// Automatically setup common mocks
setupCommonMocks();
