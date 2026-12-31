// The door is outside the app's frame: it names the browser's tab itself, and gives the name back when it is left.
import { Link, Route, Routes } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen } from '@/test-utils';
import DoorPage from './DoorPage';

vi.mock('./doorCamera', () => ({ useDoorCamera: () => ({ state: 'off', videoRef: { current: null } }) }));

beforeEach(() => {
  document.title = 'NovaGift';
  sessionStorage.clear();
});

it('names the tab "Door" while it is open, and not any more on the page after it', async () => {
  const user = userEvent.setup();
  render(
    <>
      <Link to="/door">to the door</Link>
      <Link to="/studio/events/abc/live">to Event Mode</Link>
      <Routes>
        <Route path="/door" element={<DoorPage />} />
        <Route path="*" element={<p>another page</p>} />
      </Routes>
    </>,
  );
  expect(screen.getByText('another page')).toBeInTheDocument();
  await user.click(screen.getByRole('link', { name: 'to the door' }));
  expect(document.title).toBe('Door · NovaGift');
  // The same door set up anew (a new link in the same tab) keeps the name.
  await user.click(screen.getByRole('link', { name: 'to the door' }));
  expect(document.title).toBe('Door · NovaGift');
  await user.click(screen.getByRole('link', { name: 'to Event Mode' }));
  expect(screen.getByText('another page')).toBeInTheDocument();
  expect(document.title).toBe('NovaGift');
});
