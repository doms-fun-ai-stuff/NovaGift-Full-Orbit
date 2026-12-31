/**
 * Step S28: the Guide says what this application does, as it is running now. What is switched off on the server
 * is not described, found or reachable by its address; amounts and points are the server's; every link of a
 * topic opens a real page; every button the text names exists under that name.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@/test-utils';
import { mockApi, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { CONSENT_STORAGE_KEY, CONSENT_VERSION } from '@/contexts/ConsentContext.helpers';
import { DEFAULT_EXPIRY_MINUTES } from '@/api/standard.api';
import App from '@/App';
import Guide from '../Guide';
import { guideTopics, searchGuide, type GuideFacts } from './topics';

const ALL: GuideFacts = {
  boundGifts: true,
  verifiedNames: true,
  studioUsdcFunding: true,
  minGiftAtomic: '10000000',
  newWalletMinAtomic: '30000000',
  pointsPerGift: 10,
  network: { kind: 'testnet', label: 'Stellar Testnet' },
};
const NOTHING: GuideFacts = { boundGifts: false, verifiedNames: false, studioUsdcFunding: false, minGiftAtomic: null, newWalletMinAtomic: null, pointsPerGift: null, network: null };
const words = (facts: GuideFacts) =>
  guideTopics(facts)
    .flatMap((t) => [t.label, t.title, t.action, t.tip, ...t.steps.flat(), ...t.questions.flat()])
    .join('\n');

const topic = (facts: GuideFacts, id: string) => guideTopics(facts).find((t) => t.id === id)!;
const steps = (facts: GuideFacts, id: string) => topic(facts, id).steps.flat().join(' ');
const answer = (facts: GuideFacts, id: string, question: string) => topic(facts, id).questions.find(([q]) => q === question)![1];

const serve = (settings: Record<string, unknown> = {}) => mockApi({ [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, ...settings } } });
const visit = (url = '/guide') => render(<Guide />, { routerProps: { initialEntries: [url] } });
const showTips = () => screen.getByRole('switch', { name: 'Show tips' });
const topicButtons = () => within(screen.getByRole('group', { name: 'Guide topics' })).getAllByRole('button');
const chosen = () => within(screen.getByRole('group', { name: 'Guide topics' })).getByRole('button', { pressed: true }).textContent;
const search = (text: string) => fireEvent.change(screen.getByRole('searchbox', { name: 'Search the guide' }), { target: { value: text } });

beforeEach(() => void serve());
afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.pushState({}, '', '/');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Guide: only what this server offers', () => {
  it('leaves a gift to a wallet and usernames out of the topics, the addresses, the answers and the search while they are off', async () => {
    visit('/guide?topic=wallet');
    expect(await screen.findByText(/Stellar Testnet/)).toBeInTheDocument(); // the server has answered
    expect(topicButtons().map((b) => b.textContent)).not.toContain('Send to a wallet');
    expect(chosen()).toBe('Start here');
    for (const text of ['username', 'telegram', 'copy link']) {
      search(text);
      expect(screen.getByRole('heading', { name: 'No matches' })).toBeInTheDocument();
    }
    expect(words({ ...ALL, boundGifts: false, verifiedNames: false })).not.toMatch(/username|“To a wallet”|gift to a wallet|gift to your wallet|Telegram|look(ed)? up|lookup/i);
  });

  it('describes them once the server offers them, and usernames only together with their switch', async () => {
    serve({ boundGifts: true, verifiedNames: true });
    visit('/guide?topic=wallet');
    expect(await screen.findByRole('heading', { name: 'Send a gift to one wallet' })).toBeInTheDocument();
    expect(chosen()).toBe('Send to a wallet');
    expect(screen.getByText('How do I get a username?')).toBeInTheDocument();
    expect(words({ ...ALL, verifiedNames: false })).not.toMatch(/username/i);
    // Names without gifts to a wallet: they still find a contact.
    const namesOnly = guideTopics({ ...ALL, boundGifts: false });
    expect(namesOnly.map((t) => t.id)).not.toContain('wallet');
    expect(searchGuide(namesOnly, 'username').map((r) => r.topic.id)).toEqual(['contacts']);
  });

  it('takes every amount and the points from the server, and says none of them before it has answered', async () => {
    serve({ minGiftAtomic: '20000000', newWalletMinAtomic: '55000000', pointsPerGift: 25 });
    visit('/guide?topic=send');
    const smallest = await screen.findByText(/^2 XLM\./);
    expect(smallest).toHaveTextContent('2 XLM. A wallet that has never been used can only collect a gift of 5.5 XLM or more.');
    fireEvent.click(screen.getByRole('button', { name: 'Aura Points' }));
    expect(screen.getByText('You earn 25 Aura Points for each gift that reaches someone else. The amount of the gift does not matter.')).toBeInTheDocument();

    expect(words(NOTHING)).not.toMatch(/\d+(\.\d+)? XLM|\d+ Aura Points/);
    expect(words(NOTHING)).toContain('You earn Aura Points for each gift that reaches someone else.');
  });

  it.each([
    ['testnet', 'Stellar Testnet. Gifts here move test money, which has no real value.'],
    ['simulated', 'Local simulation. Gifts here move test money, which has no real value.'],
  ])('names the network the server runs on (%s)', async (network, text) => {
    serve({ network });
    visit();
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('sends a person without a wallet to one that shows a gift on Testnet, and says to switch it there; on the simulation there is nothing to install', () => {
    const answer = (facts: GuideFacts) => guideTopics(facts).flatMap((t) => t.questions ?? []).find(([asked]) => asked === 'I have no wallet yet. What can I do?')![1];
    expect(answer(ALL)).toBe('Install a Stellar wallet, such as Varial (formerly Freighter). In Varial, open Settings, then Network, and choose Test Net. Then open the link again and enter your address. Do this before the link expires.');
    expect(answer(NOTHING)).not.toMatch(/test ?net/i);
    expect(answer({ ...ALL, network: { kind: 'simulated', label: 'Local simulation' } })).toBe('This is the local simulation, and a wallet app does not show its gifts, so there is nothing to install. On the page of the gift, choose “Use my connected wallet”: it fills in a temporary test wallet.');
  });

  it('names no network before the server has', () => {
    expect(words(NOTHING)).not.toMatch(/testnet|simulation|mainnet|test money/i);
    expect(words(NOTHING)).toContain('You find its name in Settings.');
  });
});

describe('Guide: true to the application', () => {
  it('promises nothing that is not there: no Fund page, envelope ID, claim code or Pass Wallet', () => {
    expect(words(ALL)).not.toMatch(/envelope id|claim code|pass wallet|\bfund page|find envelope|swap|auto-return|dashboard/i);
  });

  it('speaks of paying from USDC only where the server offers it, and only for an event (3.22)', () => {
    const off = { ...ALL, studioUsdcFunding: false };
    expect(words(off)).not.toMatch(/usdc/i);
    expect(answer(off, 'start', 'What is XLM?')).toContain('You pay for every gift in XLM.');
    expect(answer(ALL, 'start', 'What is XLM?')).toContain('You pay for your gifts in XLM. An event in Studio can also be paid from USDC.');
    expect(answer(ALL, 'events', 'Can I pay for an event from USDC?')).toContain('Your wallet asks you twice');
  });

  it('ends "Start here" with the gift itself (3.22), and says how a contact gets one (3.14)', () => {
    expect(topic(ALL, 'start')).toMatchObject({ action: 'Create a gift', destination: '/' });
    expect(answer({ ...ALL, boundGifts: false }, 'contacts', 'Can I send a gift to a contact?')).toBe('Yes. Choose “Send a gift” beside a person with an email. The gift form opens with the email filled in.');
    expect(answer(ALL, 'contacts', 'Can I send a gift to a contact?')).toBe('Yes. Choose “Send a gift” beside the person. The gift form opens with the email or the wallet address filled in. Check it before you send.');
  });

  it('says how to connect as the header shows it: by its words, and by its look where the words do not fit', () => {
    expect(steps(NOTHING, 'start')).toContain('Press “Connect wallet” at the top right (on a phone, the round green button), or “Connect your wallet to send” on the gift form.');
  });

  it('uses the Projects link and names the button for both an empty and a populated list', () => {
    expect(topic(ALL, 'projects').label).toBe('Projects');
    for (const [id, kind] of [['projects', 'Standard Gift'], ['events', 'QR Event']]) {
      expect(steps(ALL, id)).toContain(
        `In Projects, choose “Create your first project” if the list is empty or “+ New Project” otherwise, then choose “${kind}”.`
      );
    }
  });

  it('calls every button and field by the name it has on the page', () => {
    const root = path.resolve(process.cwd(), 'src');
    const app = (fs.readdirSync(root, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.tsx') && !f.includes('.test.') && !/pages[\\/](Guide|guide)/.test(f))
      .map((f) => fs.readFileSync(path.join(root, f), 'utf8'))
      .join('\n')
      .replace(/&apos;/g, '’')
      .replace(/\s+/g, ' ');
    const named = [...new Set([...words(ALL).matchAll(/“([^”]+)”/g)].map((m) => m[1]))];
    expect(named.length).toBeGreaterThan(20);
    expect(named.filter((name) => !app.includes(name))).toEqual([]);
  });

  it('gives the limits that the forms and the server have', () => {
    const read = (file: string) => fs.readFileSync(path.resolve(process.cwd(), file), 'utf8');
    const text = words(ALL);
    // The links of a project, the grace period and saved spots of an event, a contact import, a thank-you.
    expect(read('src/pages/studio/projects/StandardProject.tsx')).toMatch(/EXPIRY_DAYS = \[1, 3, 7, 14, 30\]/);
    expect(text).toContain('1, 3, 7, 14 or 30 days. It starts at ' + DEFAULT_EXPIRY_MINUTES / 1440 + ' days, whatever default you set in Settings.');
    const wizard = read('src/components/projects/NewProjectModal.tsx');
    expect(wizard).toContain('graceMinutes: Math.min(120,');
    expect(text).toContain('up to 120 minutes');
    expect(wizard).toContain('redemptionDays: Math.min(30, Math.max(1,');
    expect(text).toContain('1 to 30 days after the end');
    expect(read('server/src/schemas/contact.ts')).toContain('MAX_CONTACTS_PAGE_SIZE = 1000;');
    expect(text).toContain('up to 1,000 people');
    expect(read('server/src/routes/thanks.ts')).toMatch(/length <= 240/);
    expect(text).toContain('up to 240 characters');
    expect(text).toContain('1 hour, 1 day, 3 days, 7 days or 30 days. A new gift starts with 7 days');
  });

  it('says that every gift that reaches someone else earns points, not only events, and that unspent money never returns by itself', () => {
    const aura = guideTopics(ALL).find((t) => t.id === 'aura')!;
    expect(aura.questions.find(([q]) => q === 'Which gifts count?')![1]).toBe(
      'All of them: gifts by email, gifts to a wallet, gifts in a project and gifts at an event. A gift to your own wallet does not count. Money you take back does not count.'
    );
    const refund = guideTopics(ALL).find((t) => t.id === 'refund')!;
    expect(refund.questions[0]).toEqual(['Does the money come back by itself?', 'No. You always take it back yourself.']);
    // The host can also give up a saved spot (SavedSpotsTable): then its money is no longer held.
    expect(words(ALL)).toContain('until the guest collects it, the spot expires or you choose “Release spot”');
  });

  // Review 3, S1: a collected gift is booked first and paid afterwards, and that payment can also fail.
  it('says that collected money is committed, and that it has arrived only where the payment is confirmed', () => {
    expect(answer(ALL, 'refund', 'Can I take back a gift that was collected?')).toBe(
      'No. Its money is committed to the recipient, also while the payment is on its way. Look under “Payouts” on the page of the gift or the project: it has arrived when the payment is “Confirmed”.'
    );
    expect(steps(ALL, 'refund')).toContain('everything that nobody has collected and that is not held for someone');
    for (const sentence of words(ALL).split(/(?<=[.?!])\s/).filter((s) => /in (your|the) wallet of|is in your wallet|has arrived/.test(s))) {
      expect(sentence).toMatch(/^Then the money is in your wallet\.$|“Confirmed”/);
    }
  });

  // Review 3, N15: a gift to a wallet is not emailed, asks for no address and is not in everyone's list.
  it('keeps a gift by email and a gift to a wallet apart, and says nothing of the second while it is off', () => {
    const off = { ...ALL, boundGifts: false };
    expect(steps(ALL, 'projects')).toContain('We email a personal link to everyone you added by email. For a gift to a wallet, you share the link yourself.');
    expect(steps(off, 'projects')).toContain('We email a personal link to each person.');
    expect(steps(ALL, 'open')).toContain('For a gift to your wallet you enter no address: you sign in with that wallet.');
    expect(steps(off, 'open')).not.toContain('sign in');
    expect(answer(ALL, 'open', 'Who else can collect my gift?')).toContain('A gift to your wallet can only be collected with that wallet.');
    expect(words(off)).not.toMatch(/gifts? to (a|your|that) wallet/i);
    expect(answer(ALL, 'projects', 'Can I change the list later?')).toBe(
      'Yes, until you send the first gift. If the total changes after you prepared the funding, choose “Prepare funding again”.'
    );
  });

  // Review 4, N17: the server can end an emailed gift, but no page offers it; so the answer speaks of the pages.
  it('says of a gift by email what the pages offer, and not that nothing could stop it', () => {
    expect(answer(ALL, 'send', 'Can I cancel a gift I sent by email?')).toBe(
      'NovaGift has no button for that. The link works until the gift is collected or the link expires. If nobody collects it by then, you can take the money back on the gift’s page in Projects.'
    );
  });

  // Review 3, N23: RefundPanel asks again only for an amount above zero, and an event has to be over first.
  it('says what a changed amount does to a request, and every reason why there is no button', () => {
    expect(answer(ALL, 'refund', 'What if the amount changes while I confirm?')).toBe(
      'Then that request is cancelled and nothing is taken back. If something is left that you can take back, you see the new amount and confirm again.'
    );
    expect(answer(ALL, 'refund', 'Why is there no button?')).toBe(
      'There is nothing to take back now, an earlier refund is still on its way, or the event has not ended yet.'
    );
    expect(answer(ALL, 'events', 'Can I end an event early?')).toContain('You can take back the rest.');
  });

  it('promises the points for a page that is open, and not to the minute', () => {
    expect(answer(ALL, 'aura', 'When do I get my points?')).toContain('New points usually appear within a minute while this page is open.');
  });
});

describe('Guide: every link lands on a real page', () => {
  const PAGES: Record<string, RegExp> = {
    '/': /personal gift|create|send/i,
    '/open': /open a gift/i,
    '/activity': /activity/i,
    '/studio/projects': /projects/i,
    '/contacts': /contacts/i,
    '/skins': /gift studio/i,
    '/settings': /settings/i,
  };

  it.each(guideTopics(ALL).map((t) => [t.id, t.action, t.destination] as const))('%s: %s (%s)', async (id, action, destination) => {
    serve({ boundGifts: true, verifiedNames: true });
    window.history.pushState({}, '', '/guide?topic=' + id);
    render(<App />, { withRouter: false });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('link', { name: action }));
    await waitFor(() => expect(window.location.pathname + window.location.hash).toBe(destination));
    expect(screen.queryByTestId('not-found')).toBeNull();
    const [address] = destination.split('#');
    expect(PAGES[address], address).toBeDefined();
    await waitFor(() => expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent).join(' ')).toMatch(PAGES[address]));
    const place = destination.split('#')[1];
    if (place) expect(document.getElementById(place)).not.toBeNull();
  });

  it('keeps the Guide open for someone who once hid the old page, and leads to Settings', async () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify({ version: CONSENT_VERSION, preferences: { necessary: true, functional: true } }));
    localStorage.setItem('nv.consent.functional', 'true');
    localStorage.setItem('nv.guide.hidden', JSON.stringify({ timestamp: Date.now(), value: true, expiryMs: 90 * 24 * 60 * 60 * 1000 }));
    window.history.pushState({}, '', '/guide');
    render(<App />, { withRouter: false });
    expect(await screen.findByRole('heading', { level: 1, name: 'NovaGift Guide' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/guide');
    await userEvent.click(screen.getByRole('link', { name: 'Settings for this browser' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
  });
});

describe('Guide: finding an answer', () => {
  it('finds answers by the start of their words, in any topic, and opens the topic they belong to', async () => {
    visit();
    expect(searchGuide(guideTopics(ALL), '  How do I add CONFETTI? ').map((r) => r.topic.id)).toEqual(['studio']);
    expect(searchGuide(guideTopics(ALL), ' ? ')).toEqual([]);
    search('confetti');
    expect(screen.getByRole('heading', { name: '1 result' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Gift Studio guide' }));
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(chosen()).toBe('Gift Studio');
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  it('clears the search with Escape or its button, and suggests words that do find something', () => {
    visit();
    search('zzz');
    const hint = screen.getByText(/^Try one word/).textContent!;
    const suggested = [...hint.matchAll(/“([^”]+)”/g)].map((m) => m[1]);
    expect(suggested).toHaveLength(3);
    for (const word of suggested) expect(searchGuide(guideTopics(NOTHING), word), word).not.toEqual([]);
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    expect(screen.getByRole('searchbox')).toHaveValue('');
    search('points');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search field' }));
    expect(screen.getByRole('searchbox')).toHaveFocus();
    expect(topicButtons().length).toBeGreaterThan(5);
  });

  it('opens a topic from its address, and the first one for an address it does not know', () => {
    visit('/guide?topic=aura');
    expect(chosen()).toBe('Aura Points');
    cleanup();
    visit('/guide?topic=passes');
    expect(chosen()).toBe('Start here');
  });
});

describe('Guide: tips', () => {
  it('hides them while the page is open, on every topic, and stores nothing', () => {
    // A browser that may keep choices: the switch in Settings is about the default expiry alone.
    localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify({ version: CONSENT_VERSION, preferences: { necessary: true, functional: true } }));
    localStorage.setItem('nv.consent.functional', 'true');
    localStorage.setItem('nv.guide.hidden', JSON.stringify({ value: true, timestamp: Date.now() })); // what the earlier Guide left behind
    visit();
    expect(showTips()).toHaveAttribute('aria-checked', 'true');
    const before = { ...localStorage };
    fireEvent.click(showTips());
    fireEvent.click(screen.getByRole('button', { name: 'Contacts' }));
    expect(showTips()).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('Tips are off until you leave this page.')).toBeInTheDocument();
    expect({ ...localStorage }).toEqual(before);
    cleanup();
    visit();
    expect(showTips()).toHaveAttribute('aria-checked', 'true');
  });
});
