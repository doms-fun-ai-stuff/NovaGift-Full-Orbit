/**
 * The platform, the record and the ribbon initial on the sender's stage (UI integration, step S21b).
 *
 * The platform ("Display: White or Alabaster") is a way of looking at a design. It is offered only where
 * a sender edits a design of editions 3 to 5, it is never part of the design, and a recipient's page never
 * has it. The ribbon initial is part of the design: only the two gifts of edition 4 carry one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@/test-utils';
import { newPresentationSchema, type Presentation } from '@/lib/presentation';
import { GiftExperience } from './GiftExperience';
import { GiftViewer } from './GiftViewer';
import { useDesign } from './useDesign';

// Stand-ins for the two 3D modules. Each says it has drawn and shows what the stage handed it.
type Handed = {
  design: Presentation;
  onReady: () => void;
  motion?: boolean;
  floating?: boolean;
  platform?: { lifted: boolean; motion: boolean };
  confetti?: { launch: number; shake: number };
};
vi.mock('./GiftModel', async () => {
  const { useEffect } = await import('react');
  function EarlierModel(props: Handed) {
    const { onReady } = props;
    useEffect(() => onReady(), [onReady]);
    return (
      <i
        data-testid="earlier-model"
        data-props={Object.keys(props).filter((key) => (props as Record<string, unknown>)[key] !== undefined).sort().join(' ')}
      />
    );
  }
  return { default: EarlierModel };
});
vi.mock('./collection/GiftModel', async () => {
  const { useEffect } = await import('react');
  function CollectionModel({ design, onReady, motion, floating, platform, confetti }: Handed) {
    useEffect(() => onReady(), [onReady]);
    return (
      <i
        data-testid="collection-model"
        data-initial={design.initial ?? ''}
        data-motion={String(motion)}
        data-floating={String(floating)}
        data-platform={platform ? (platform.lifted ? 'lifted' : 'standing') : 'none'}
        data-confetti={confetti ? (confetti.shake ? 'shaken' : 'landing') : 'none'}
      />
    );
  }
  return { default: CollectionModel };
});

const stage = () => document.querySelector('.nv-stage')!;
const model = () => screen.findByTestId('collection-model');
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
/** The sender's editor as the gift form and Gift Studio mount it: a design that can change, and the viewer. */
const held: { design?: Presentation; change?: (value: Partial<Presentation>) => void; chooseOriginal?: (skin: Presentation['skin']) => void } = {};
function Editor({ start }: { start: Presentation }) {
  const editor = useDesign(start);
  held.design = editor.design;
  held.change = editor.change;
  held.chooseOriginal = editor.chooseOriginal;
  return <GiftViewer design={editor.design} editor={editor} inspect />;
}
const editor = (start: Presentation) => render(<Editor start={start} />);
const button = (name: string | RegExp) => screen.getByRole('button', { name });

class Observer {
  constructor(private report: (entries: Array<{ isIntersecting: boolean }>) => void) {}
  observe() {
    this.report([{ isIntersecting: true }]);
  }
  disconnect() {}
}
beforeEach(() => {
  vi.stubGlobal('WebGL2RenderingContext', class {});
  vi.stubGlobal('IntersectionObserver', Observer);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
  held.design = held.change = held.chooseOriginal = undefined;
});

describe('the display a sender looks at a design on', () => {
  it('starts on White: the gift floats as before, and nothing about a platform is on the stage', async () => {
    editor(gift('wax', 'signature', 5));
    const display = screen.getByRole('group', { name: 'Preview background' });
    expect(within(display).getByRole('button', { name: 'White' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(display).getByRole('button', { name: 'Alabaster' })).toHaveAttribute('aria-pressed', 'false');
    expect(await model()).toHaveAttribute('data-platform', 'none');
    expect(await model()).toHaveAttribute('data-floating', 'true');
    expect(stage()).not.toHaveAttribute('data-placement');
    expect(screen.queryByRole('button', { name: 'Pick up' })).toBeNull();
  });

  it('on Alabaster the gift stands on the platform; it can be picked up and set down again', async () => {
    editor(gift('heirloom', 'heirloom', 3));
    fireEvent.click(button('Alabaster'));
    expect(stage()).toHaveAttribute('data-placement', 'seated');
    expect(await model()).toHaveAttribute('data-platform', 'standing');
    expect(await model()).toHaveAttribute('data-floating', 'false');
    // Standing, it turns but does not tilt, and cannot be made smaller than the platform it stands on.
    expect(button('Zoom out')).toBeDisabled();
    await waitFor(() => expect(button('Pick up')).toBeEnabled());
    fireEvent.click(button('Pick up'));
    expect(stage()).toHaveAttribute('data-placement', 'held');
    expect(await model()).toHaveAttribute('data-platform', 'lifted');
    expect(button('Zoom out')).toBeEnabled();
    fireEvent.click(button('Set down'));
    expect(stage()).toHaveAttribute('data-placement', 'seated');
    fireEvent.click(button('White'));
    expect(stage()).not.toHaveAttribute('data-placement');
    expect(await model()).toHaveAttribute('data-platform', 'none');
  });

  it('is not part of the design: choosing Alabaster changes nothing a gift would carry', async () => {
    editor(gift('present', 'coral', 4, { celebration: 'starlight' }));
    const before = JSON.stringify(held.design);
    const kept = JSON.stringify({ ...localStorage });
    fireEvent.click(button('Alabaster'));
    await waitFor(() => expect(button('Pick up')).toBeEnabled());
    fireEvent.click(button('Pick up'));
    expect(JSON.stringify(held.design)).toBe(before);
    expect(JSON.stringify({ ...localStorage })).toBe(kept); // and nothing about it is kept on the device
  });

  it.each([
    ['Emerald Note Card, edition 2', gift('card', 'emerald', 2)],
    ['an original envelope', gift(undefined, 'silver', 1)],
  ])('is not offered for %s, which keeps the earlier model and is handed nothing new', async (_what, design) => {
    editor(design);
    expect(screen.queryByRole('group', { name: 'Preview background' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Ribbon detail' })).toBeNull();
    const earlier = await screen.findByTestId('earlier-model');
    // Exactly what the earlier model was handed before this step.
    expect(earlier).toHaveAttribute('data-props', 'active design designPreview floating onFailure onReady phase startedAt view');
    expect(stage()).not.toHaveAttribute('data-placement');
  });

  it('a design that leaves the collection while on Alabaster simply floats again', async () => {
    editor(gift('card', 'iceglass', 3));
    fireEvent.click(button('Alabaster'));
    expect(stage()).toHaveAttribute('data-placement', 'seated');
    act(() => held.chooseOriginal!('silver'));
    expect(await screen.findByTestId('earlier-model')).toBeInTheDocument();
    expect(stage()).not.toHaveAttribute('data-placement');
    expect(screen.queryByRole('button', { name: 'Pick up' })).toBeNull();
  });

  it('is never on a recipient\'s page', async () => {
    recipient(gift('present', 'silver', 4, { initial: 'M' }));
    expect(await model()).toHaveAttribute('data-platform', 'none');
    expect(screen.queryByRole('group', { name: 'Preview background' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Ribbon detail' })).toBeNull();
    expect(stage()).not.toHaveAttribute('data-placement');
  });

  it('without WebGL the still picture stands on the platform and there is nothing to pick up', () => {
    vi.unstubAllGlobals();
    editor(gift('wax', 'holoBlue', 3));
    fireEvent.click(button('Alabaster'));
    expect(stage()).toHaveAttribute('data-renderer', 'static');
    expect(stage()).toHaveAttribute('data-placement', 'seated');
    expect(document.querySelector('.nv-poster img')).toHaveAttribute('src', '/gifts/editions/v3-wax-holoBlue.webp');
    expect(screen.queryByRole('button', { name: 'Pick up' })).toBeNull();
  });
});

describe('the record of Midnight Vinyl', () => {
  it('can be paused and spun again; the pause stops the model\'s motion only', async () => {
    editor(gift('present', 'silver', 4));
    expect(await model()).toHaveAttribute('data-motion', 'true');
    fireEvent.click(await screen.findByRole('button', { name: 'Pause record' }));
    expect(await model()).toHaveAttribute('data-motion', 'false');
    expect(button('Motion on')).toHaveAttribute('aria-pressed', 'true'); // the motion setting itself is untouched
    fireEvent.click(button('Spin record'));
    expect(await model()).toHaveAttribute('data-motion', 'true');
  });

  it('has no pause control on any other design, nor with motion off', async () => {
    editor(gift('present', 'coral', 4));
    await model();
    expect(screen.queryByRole('button', { name: 'Pause record' })).toBeNull();
    cleanup();
    localStorage.setItem('nova.motion', 'off');
    editor(gift('present', 'silver', 4));
    await model();
    expect(screen.queryByRole('button', { name: 'Pause record' })).toBeNull();
  });
});

describe('the initial on the ribbon', () => {
  it.each([
    ['Midnight Vinyl', gift('present', 'silver', 4), 'Note'],
    ['Velvet Bloom', gift('present', 'coral', 4), 'Logo'],
  ])('%s: the sender chooses a letter, and it becomes part of the design a gift carries', async (_what, design, plain) => {
    editor(design);
    const ribbon = screen.getByRole('group', { name: 'Ribbon detail' });
    expect(within(ribbon).getByRole('button', { name: plain })).toHaveAttribute('aria-pressed', 'true');
    expect(held.design!.initial).toBeUndefined();
    fireEvent.click(within(ribbon).getByRole('button', { name: 'Initial' }));
    expect(screen.getAllByRole('button', { name: /^Initial [A-Z]$/ })).toHaveLength(26);
    fireEvent.click(button('Initial M'));
    expect(held.design).toEqual({ ...design, initial: 'M' });
    expect(newPresentationSchema.safeParse(held.design).success).toBe(true); // the server's rule for a new gift
    expect(stage()).toHaveAttribute('data-initial', 'M');
    expect(await model()).toHaveAttribute('data-initial', 'M');
    expect(document.querySelector('.nv-interact')!.getAttribute('aria-label')).toContain('Ribbon initial M.');
    expect(within(ribbon).getByRole('button', { name: /^Initial · M/ })).toHaveAttribute('aria-pressed', 'true');
    // And back to the plain ribbon.
    fireEvent.click(within(ribbon).getByRole('button', { name: plain }));
    expect(held.design).toEqual(design);
    expect(stage()).not.toHaveAttribute('data-initial');
  });

  it('is offered for no other design', () => {
    for (const design of [gift('present', 'vaporwave', 3), gift('wax', 'signature', 5), gift('heirloom', 'coral', 3), gift('card', 'silver', 3)]) {
      editor(design);
      expect(screen.queryByRole('group', { name: 'Ribbon detail' })).toBeNull();
      cleanup();
    }
  });

  it('does not follow the sender to a design that has no ribbon', () => {
    editor(gift('present', 'silver', 4, { initial: 'K' }));
    expect(held.design!.initial).toBe('K');
    act(() => held.change!({ wrap: 'present', skin: 'emerald', assetVersion: 3 }));
    expect(held.design).toEqual(gift('present', 'emerald', 3));
    expect(newPresentationSchema.safeParse(held.design).success).toBe(true);
    cleanup();
    editor(gift('present', 'coral', 4, { initial: 'K' }));
    act(() => held.chooseOriginal!('silver'));
    expect(held.design!.initial).toBeUndefined();
    expect(newPresentationSchema.safeParse(held.design).success).toBe(true);
  });

  it('is shown to the recipient as sent, in 3D and on the still picture alike', async () => {
    recipient(gift('present', 'silver', 4, { initial: 'M' }));
    expect(await model()).toHaveAttribute('data-initial', 'M');
    cleanup();
    vi.unstubAllGlobals(); // no WebGL: the picture stands in, with the letter drawn over it
    recipient(gift('present', 'silver', 4, { initial: 'M' }));
    const letter = document.querySelector('.nv-poster .nv-static-initial text');
    expect(letter).toHaveTextContent('M');
    fireEvent.click(button('Back'));
    expect(document.querySelector('.nv-static-initial')).toBeNull(); // the ribbon is on the front
  });

  it('on the still picture, the flower\'s initial leaves with its lid when the gift opens', () => {
    vi.unstubAllGlobals();
    recipient(gift('present', 'coral', 4, { initial: 'Q', reveal: 'instant' }));
    expect(document.querySelector('.nv-static-initial text')).toHaveTextContent('Q');
    fireEvent.click(button('Open gift'));
    expect(stage()).toHaveAttribute('data-phase', 'open');
    expect(document.querySelector('.nv-static-initial')).toBeNull();
    expect(document.querySelector('.nv-message strong')).toHaveTextContent('3 XLM');
  });
});
