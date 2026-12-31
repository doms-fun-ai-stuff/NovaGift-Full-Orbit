/**
 * The 3D models on the stage (UI integration, step S21a).
 *
 * Which model draws which gift: editions 3 to 5 the collection's, editions 1 and 2 the earlier one, never
 * the other way round. When a model is loaded: on a recipient's stage once the stage is on screen; on an
 * editor's stage (the gift form, Gift Studio) on arrival, as before this step. And that the amount, the
 * note and the collect action never wait for a model.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@/test-utils';
import { currentDesigns, type Presentation } from '@/lib/presentation';
import { GiftExperience } from './GiftExperience';
import { GiftViewer } from './GiftViewer';

// Stand-ins for the two 3D modules: each records the design it was asked to draw and says when it has drawn.
const drawn = vi.hoisted(() => ({ earlier: [] as string[], collection: [] as string[], ready: true }));
const name = (design: Presentation) => [design.assetVersion, design.wrap ?? 'no wrap', design.skin].join(' ');
vi.mock('./GiftModel', async () => {
  const { useEffect } = await import('react');
  function EarlierModel({ design, onReady }: { design: Presentation; onReady: () => void }) {
    useEffect(() => {
      drawn.earlier.push(name(design));
      if (drawn.ready) onReady();
    }, [design, onReady]);
    return <i data-testid="earlier-model" />;
  }
  return { default: EarlierModel };
});
vi.mock('./collection/GiftModel', async () => {
  const { useEffect } = await import('react');
  function CollectionModel({ design, onReady, motion }: { design: Presentation; onReady: () => void; motion: boolean }) {
    useEffect(() => {
      drawn.collection.push(name(design));
      if (drawn.ready) onReady();
    }, [design, onReady]);
    return <i data-testid="collection-model" data-motion={String(motion)} />;
  }
  return { default: CollectionModel };
});

const stage = () => document.querySelector('.nv-stage')!;
const gift = (wrap: Presentation['wrap'], skin: Presentation['skin'], assetVersion: Presentation['assetVersion'], extra: Partial<Presentation> = {}): Presentation => ({
  version: 1,
  assetVersion,
  skin,
  ...(wrap ? { wrap } : {}),
  reveal: 'unfold',
  celebration: 'none',
  ...extra,
});
const recipient = (design: Presentation) =>
  render(
    <GiftExperience design={design} amount="3" asset="XLM" message="Enjoy!" senderName="Dana">
      <button type="button">Collect gift</button>
    </GiftExperience>
  );
/** What a recipient must be able to read and press once the gift is open. */
function expectMoneyAndWords() {
  expect(document.querySelector('.nv-message strong')).toHaveTextContent('3 XLM');
  expect(document.querySelector('.nv-message blockquote')).toHaveTextContent('Enjoy!');
  expect(screen.getByRole('button', { name: 'Collect gift' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Collect gift' })).toBeEnabled();
}

/** A browser's observer, reduced to what the stage uses: it reports the stage as on screen, or as the test says. */
const screenful = { report: (_entries: Array<{ isIntersecting: boolean }>) => {}, onScreen: true };
class Observer {
  constructor(callback: typeof screenful.report) {
    screenful.report = callback;
  }
  observe() {
    if (screenful.onScreen) screenful.report([{ isIntersecting: true }]);
  }
  disconnect() {}
}
// The stage loads each module when it first needs it. Loaded here, that first load is not counted against the one
// second a search on the page waits, which a busy machine can use up.
beforeAll(() => Promise.all([import('./GiftModel'), import('./collection/GiftModel')]), 60_000);
beforeEach(() => {
  vi.stubGlobal('WebGL2RenderingContext', class {});
  vi.stubGlobal('IntersectionObserver', Observer);
  screenful.onScreen = true;
  drawn.ready = true;
});
afterEach(() => {
  cleanup();
  drawn.earlier.length = 0;
  drawn.collection.length = 0;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

describe('which model draws a gift', () => {
  it.each(currentDesigns.filter((design) => design.assetVersion >= 3).map(({ wrap, skin, assetVersion }) => [wrap, skin, assetVersion] as const))(
    '%s %s, edition %i: the collection model, and its own picture until that model has drawn',
    async (wrap, skin, assetVersion) => {
      drawn.ready = false;
      recipient(gift(wrap, skin, assetVersion));
      expect(await screen.findByTestId('collection-model')).toBeInTheDocument();
      expect(stage()).toHaveAttribute('data-renderer', 'poster');
      expect(document.querySelector('.nv-poster img')).toHaveAttribute('src', '/gifts/editions/v' + assetVersion + '-' + wrap + '-' + skin + '.webp');
      // The model notes what it was asked to draw in an effect, which can run after the model is on the page.
      await waitFor(() => expect(drawn.collection).toEqual([[assetVersion, wrap, skin].join(' ')]));
      expect(drawn.earlier).toEqual([]);
      expect(screen.queryByTestId('earlier-model')).toBeNull();
    }
  );

  it.each([
    ['a Red Seal of edition 2', gift('wax', 'signature', 2)],
    ['a keepsake of edition 2', gift('heirloom', 'heirloom', 2)],
    ['a present of edition 2', gift('present', 'vaporwave', 2)],
    ['Emerald Note Card, edition 2 and still issued', gift('card', 'emerald', 2)],
    ['an original envelope', gift(undefined, 'silver', 1)],
    ['an original present', gift('present', 'iceglass', 1)],
    ['an original keepsake', gift(undefined, 'heirloom', 1)],
  ])('%s keeps the earlier model: the collection model is never asked for it', async (_what, design) => {
    recipient(design);
    expect(await screen.findByTestId('earlier-model')).toBeInTheDocument();
    await waitFor(() => expect(stage()).toHaveAttribute('data-renderer', 'webgl'));
    expect(drawn.earlier).toEqual([name(design)]);
    expect(drawn.collection).toEqual([]);
    expect(screen.queryByTestId('collection-model')).toBeNull();
  });

  it('shows the model once it has drawn, and tells it whether motion is on', async () => {
    recipient(gift('present', 'silver', 4));
    const model = await screen.findByTestId('collection-model');
    await waitFor(() => expect(stage()).toHaveAttribute('data-renderer', 'webgl'));
    expect(document.querySelector('.nv-poster')).toBeNull();
    expect(model).toHaveAttribute('data-motion', 'true');
  });
});

describe('when a model is loaded', () => {
  it('on a recipient\'s stage, only once the stage is on screen', async () => {
    screenful.onScreen = false;
    recipient(gift('wax', 'signature', 5));
    act(() => screenful.report([{ isIntersecting: false }]));
    await new Promise((done) => setTimeout(done, 20));
    expect(drawn.collection).toEqual([]);
    expect(stage()).toHaveAttribute('data-renderer', 'poster');
    expect(document.querySelector('.nv-poster img')).toHaveAttribute('src', '/gifts/editions/v5-wax-signature.webp');
    act(() => screenful.report([{ isIntersecting: true }]));
    expect(await screen.findByTestId('collection-model')).toBeInTheDocument();
  });

  it.each([
    ['the collection model', gift('wax', 'signature', 5), 'collection-model'],
    ['the earlier model', gift('wax', 'signature', 2), 'earlier-model'],
  ])('on an editor\'s stage, %s is mounted on arrival, with nothing asked, as before this step', async (_what, design, marker) => {
    // The gift form and Gift Studio show the live 3D gift at once: that is the feature (decision of the integration lead).
    screenful.onScreen = false; // wherever the page is scrolled to, as at the baseline
    drawn.ready = false; // the model has not drawn yet
    render(<GiftViewer design={design} />);
    expect(await screen.findByTestId(marker)).toBeInTheDocument();
    // Until it has drawn, the design's own picture stands in.
    expect(stage()).toHaveAttribute('data-renderer', 'poster');
    expect(document.querySelector('.nv-poster img')).toBeInTheDocument();
  });

  it('on an editor\'s stage, the picture gives way to the model once it has drawn', async () => {
    render(<GiftViewer design={gift('card', 'iceglass', 3)} />);
    expect(await screen.findByTestId('collection-model')).toBeInTheDocument();
    await waitFor(() => expect(stage()).toHaveAttribute('data-renderer', 'webgl'));
    expect(document.querySelector('.nv-poster')).toBeNull();
  });
});

describe('the amount, the note and the collect action never wait for the model', () => {
  it('with motion off: opening shows them at once', async () => {
    localStorage.setItem('nova.motion', 'off');
    recipient(gift('present', 'coral', 4, { celebration: 'starlight' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open gift' }));
    expect(stage()).toHaveAttribute('data-phase', 'open');
    expectMoneyAndWords();
    expect(screen.queryByRole('button', { name: 'Skip animation' })).toBeNull();
  });

  it('after Skip: they are shown the moment the recipient skips the opening', () => {
    recipient(gift('heirloom', 'amethyst', 3, { celebration: 'confetti' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open gift' }));
    expect(stage()).toHaveAttribute('data-phase', 'opening');
    expect(document.querySelector('.nv-message strong')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Skip animation' }));
    expect(stage()).toHaveAttribute('data-phase', 'open');
    expectMoneyAndWords();
  });

  it('with a model that never finishes drawing: the opening still ends on time, and a picture stands in after six seconds', () => {
    vi.useFakeTimers();
    drawn.ready = false;
    recipient(gift('card', 'starlight', 3));
    fireEvent.click(screen.getByRole('button', { name: 'Open gift' }));
    act(() => void vi.advanceTimersByTime(1600));
    expect(stage()).toHaveAttribute('data-phase', 'open');
    expectMoneyAndWords();
    act(() => void vi.advanceTimersByTime(6000));
    expect(stage()).toHaveAttribute('data-renderer', 'static');
    expect(document.querySelector('.nv-poster img')).toHaveAttribute('src', '/gifts/editions/v3-card-starlight-open.webp');
    expectMoneyAndWords();
  });

  it('without WebGL: no 3D code is asked for at all, the picture stands in, and opening works', async () => {
    vi.unstubAllGlobals();
    recipient(gift('wax', 'holoBlue', 3));
    await new Promise((done) => setTimeout(done, 20));
    expect(stage()).toHaveAttribute('data-renderer', 'static');
    expect([...drawn.collection, ...drawn.earlier]).toEqual([]);
    expect(document.querySelector('.nv-poster img')).toHaveAttribute('src', '/gifts/editions/v3-wax-holoBlue.webp');
    fireEvent.click(screen.getByRole('button', { name: 'Open gift' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip animation' }));
    expectMoneyAndWords();
    expect(document.querySelector('.nv-poster img')).toHaveAttribute('src', '/gifts/editions/v3-wax-holoBlue-open.webp');
  });
});
