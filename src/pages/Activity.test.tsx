import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@/test-utils';
import { mockApi } from '@/test/apiMocks';
import { Activity } from './Activity';

// The existing activity view is not this test's subject (it signs in and reads envelope activity).
vi.mock('@/components/activity/ActivityView', () => ({ ActivityView: () => <div data-testid="activity-view">Activity</div> }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Review correction (b): "Back to Activity" led to a page with no thank-yous on it.
it('the Activity page carries the list of thank-yous, where the bell\'s "All thank-yous" points', () => {
  mockApi({});
  render(<Activity />, { routerProps: { initialEntries: ['/activity#thank-yous'] } });
  const list = screen.getByTestId('thank-you-list');
  expect(list).toHaveAttribute('id', 'thank-yous');
  expect(screen.getByRole('heading', { name: 'Thank-yous' })).toHaveFocus(); // arriving from the bell lands on the list
  expect(screen.getByTestId('activity-view')).toBeVisible(); // the existing page is still there, unchanged
});
