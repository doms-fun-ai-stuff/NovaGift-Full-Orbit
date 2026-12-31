/** How the app's request cache behaves unless a request says otherwise. The page tests use the same (test/renderRoute). */
export const QUERY_DEFAULTS = {
  staleTime: 10_000, // 10 seconds
  retry: 2,
  refetchOnWindowFocus: false,
};
