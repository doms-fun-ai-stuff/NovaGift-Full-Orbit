/**
 * Where a page starts. A page opened by a link starts at its top: without this the browser keeps the place of the page
 * before, and "Use for this gift" opened the gift form part-way down. Back, a reload, a link to a place inside a page
 * and a filter of the same page keep theirs. (That Back really returns to the place is the browser's own work.)
 */
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Link, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { cleanup, render, screen } from '@/test-utils';
import { mockApi } from '@/test/apiMocks';
import { AppLayout } from './AppLayout';

vi.mock('./Header', () => ({ Header: () => null }));
vi.mock('./Sidebar', () => ({ Sidebar: () => null }));

function Page({ name }: { name: string }) {
  const navigate = useNavigate();
  const [, setParams] = useSearchParams();
  return (
    <>
      <h1>{name}</h1>
      <Link to="/guide">a link to the Guide</Link>
      <Link to="/project#funding">a link to its funding</Link>
      <button onClick={() => navigate(-1)}>Back</button>
      <button onClick={() => navigate('/create', { state: { presentation: {} } })}>Use for this gift</button>
      <button onClick={() => setParams({ kind: 'sent' })}>a filter</button>
      <button onClick={() => setParams({}, { replace: true })}>tidy the address</button>
    </>
  );
}
function Preview() {
  useEffect(() => () => window.scrollTo(0, 700), []);
  return <Page name="preview" />;
}
const app = (wallet: string) => (
  <Routes>
    <Route path="/gift/:locator" element={<Page name="Outside" />} />
    <Route path="/" element={<AppLayout key={wallet} />}>
      {['guide', 'skins', 'project'].map((path) => (
        <Route key={path} path={path} element={<Page name={path} />} />
      ))}
      <Route path="preview" element={<Preview />} />
      <Route path="create" element={<Page name="Create" />} />
    </Route>
  </Routes>
);
const at = (...initialEntries: string[]) => ({ routerProps: { initialEntries } });
const press = (name: string) => userEvent.click(screen.getByText(name));
let top: ReturnType<typeof vi.fn>;

beforeEach(() => {
  mockApi({});
  top = vi.fn();
  vi.stubGlobal('scrollTo', top);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a page opened by a link', () => {
  it.each([
    ['a link to the Guide', 'guide'],
    ['Use for this gift', 'Create'],
  ])('%s: starts at its top', async (link, name) => {
    render(app('one'), at('/skins'));
    expect(top, 'the first page is the browser\'s').not.toHaveBeenCalled();
    await press(link);
    expect(screen.getByRole('heading')).toHaveTextContent(name);
    expect(top.mock.calls).toEqual([[0, 0]]);
  });

  it('starts at its top although the page it leaves puts back a place of its own', async () => {
    // As the recipient's preview does (GiftExperience): it closes by returning to where the form was.
    render(app('one'), at('/preview'));
    await press('a link to the Guide');
    expect(top.mock.calls).toEqual([
      [0, 700],
      [0, 0],
    ]);
  });

  it('starts at its top when it comes from a page without this frame', async () => {
    render(app('one'), at('/gift/abc'));
    await press('Use for this gift');
    expect(screen.getByRole('heading')).toHaveTextContent('Create');
    expect(top.mock.calls).toEqual([[0, 0]]);
  });
});

describe('what keeps its place', () => {
  it('Back', async () => {
    render(app('one'), at('/skins'));
    await press('a link to the Guide');
    top.mockClear();
    await press('Back');
    expect(screen.getByRole('heading')).toHaveTextContent('skins');
    expect(top).not.toHaveBeenCalled();
  });

  it('a link to a place inside a page', async () => {
    render(app('one'), at('/skins'));
    await press('a link to its funding');
    expect(screen.getByRole('heading')).toHaveTextContent('project');
    expect(top).not.toHaveBeenCalled();
  });

  it('a filter, and an address tidied, on the same page', async () => {
    render(app('one'), at('/guide'));
    await press('a filter');
    await press('tidy the address');
    expect(top).not.toHaveBeenCalled();
  });

  it('a wallet change, which mounts the same page afresh', async () => {
    const { rerender } = render(app('one'), at('/skins'));
    await press('a link to the Guide');
    top.mockClear();
    rerender(app('two'));
    expect(top).not.toHaveBeenCalled();
  });
});
