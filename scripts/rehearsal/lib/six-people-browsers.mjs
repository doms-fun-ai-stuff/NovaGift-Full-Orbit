// The six people's acts on screen, each in a browser of their own (six-people-profiles.mjs). What a person does in the plan
// is done here by pressing and typing, found by test id or by the name a person reads. By request there are only reads, to
// see what another person or the server has at that moment, and the helper's own work: the earlier evening, the payment to
// Noor, the rig's clock. What a step checks is whether that step worked; whether the money is right is the observer's to say.
//
// Ari sets up his project with the keyboard alone: Tab until the control has the focus, then Enter, Space, the arrows or
// typing, as the control asks for. A control that the keyboard never reaches ends the run: that is a finding.
//
// `presses` counts the button that decides (Send, Collect, Convert, Fund, Take back), once for a press. `asked_wallet`
// is what the simulated wallet of the person was really asked in that act. `said` is a sentence that was on the screen.
import { stripVTControlCharacters } from 'node:util';
import { expect } from '@playwright/test';
import { TOUCH } from './six-people-profiles.mjs';
import { stroops } from './six-people-usdc.mjs';

const GIFT_XLM = 3;
const EVENT_GUESTS = 3;
const HOUR = 3_600_000;
const MINUTE = 60_000;
/** More presses of Tab than any page of the app has controls: a whole round and back. */
const TABS = 200;
/** A page that has to load, read and answer. */
const SEEN_MS = 60_000;
/** A payment that has to be sent and confirmed. */
const PAID_MS = 150_000;
/** The Studio reads of one project page while a person does one thing on it: its first reads, those after each act, and a minute of looking. */
const STUDIO_PAGE_READS = 25;
/** The server's own answer to a creation: after this long the page is asked instead. */
const CREATED_MS = 60_000;

/** The acts of requestHands that stay as they are: reads, and what the helper does. */
export const BY_REQUEST = ['busy_evening', 'starting_point', 'topup'];

/** Playwright's messages go on for lines, with colours and what the page held; the first line says what was waited for. */
export const firstWords = (error) => stripVTControlCharacters(String(error?.message ?? error)).split('\n')[0].replace(/^Error: /, '').trim();

/** `world` as for requestHands, with `browsers` (createBrowsers) and keepFinding(person, error). `helper`: those hands. */
export function browserHands(world, helper) {
  const { people, pace, record, run, browsers, ledger, mail } = world;
  const gifts = new Map(); // by project name: { id, path, note, since }
  const events = new Map(); // by 'EA' or 'EB': { id, codes, endAt, spot }
  const drafts = new Map(); // by person: { id, name, saved }
  const mailed = []; // the links of emailed gifts and spots that were collected, for the last look
  let notes = 0;
  let pressed = 0;
  let byKeyboard = false;
  let unchecked = null; // the person at the door whose wallet was not checked

  // ---------------------------------------------------------------- what a person does with a page
  const page = (person) => browsers.page(person);
  const on = (person, testId) => page(person).getByTestId(testId);
  /**
   * Where the keyboard is, seen from a control: 'here'; for the card of a radio choice 'choice' (on it), 'chosen' (on it, and
   * it is the chosen one) or 'group' (on another card of the same choice, where the arrows go on); 'away' otherwise.
   */
  const keyboardAt = (target) => target.evaluate((element) => {
    const now = document.activeElement;
    if (now === element) return 'here';
    const choice = element.matches('label') ? element.control : null;
    if (!choice || choice.type !== 'radio' || now?.type !== 'radio' || now.name !== choice.name) return 'away';
    if (now !== choice) return 'group';
    return choice.checked ? 'chosen' : 'choice';
  });
  /** Ari has no mouse: Tab until the control has the focus, the arrows within a choice. What cannot be reached ends the step. */
  async function reach(person, target, arrived) {
    for (let i = 0; i < TABS; i += 1) {
      const at = await keyboardAt(target);
      if (arrived.includes(at)) return at;
      await page(person).keyboard.press(at === 'group' ? 'ArrowDown' : at === 'choice' ? 'Space' : 'Tab');
    }
    throw new Error('the keyboard does not reach a control: ' + TABS + ' presses of Tab, and it never had the focus (' + ((await target.getAttribute('data-testid')) ?? 'no test id') + ')');
  }
  async function press(person, target) {
    if (!byKeyboard) return TOUCH.includes(person) ? target.tap() : target.click();
    if ((await reach(person, target, ['here', 'chosen'])) === 'here') await page(person).keyboard.press('Enter');
  }
  async function type(person, target, text) {
    if (!byKeyboard) return target.fill(text);
    await reach(person, target, ['here']);
    await page(person).keyboard.press('Control+A');
    await page(person).keyboard.type(text);
  }
  /** The press that decides something: it is counted, and it is made once. */
  async function decide(note, person, target) {
    pressed += 1;
    note.presses = pressed;
    note.pressed = { ...note.pressed, [person]: (note.pressed?.[person] ?? 0) + 1 };
    await press(person, target);
  }
  async function see(target, what, timeout = SEEN_MS) {
    await expect(target, what).toBeVisible({ timeout });
    return target;
  }
  const textOf = async (target) => (await target.innerText()).trim();
  async function go(person, path) {
    if (path.startsWith('/studio')) await pace.roomForStudio(STUDIO_PAGE_READS);
    await page(person).goto(path);
    await expect(page(person).locator('#root:not(:has(.nv-boot))'), 'the app to start').toHaveCount(1, { timeout: SEEN_MS });
  }
  const isAt = (person, path) => new URL(page(person).url()).pathname === path;
  const goOnce = (person, path) => (isAt(person, path) ? undefined : go(person, path));
  const words = (person) => {
    const text = 'A test note from ' + person + ', number ' + ++notes;
    record.keepOut(text);
    return { note: text, senderName: person + ' (test persona)' };
  };

  /**
   * A press that creates a project (`count` 2: an event, which is a project and an event), in its turn. It ends when the
   * server has answered. A refusal is said as the page says it, and nothing is pressed again.
   */
  async function createInTurn(note, person, target, count = 1) {
    const answered = await world.creations(count);
    let left = count;
    let settle;
    const outcome = new Promise((done) => (settle = done));
    const onResponse = (response) => {
      if (response.request().method() !== 'POST' || !/^\/api\/qr\/(?:projects|events)$/.test(new URL(response.url()).pathname)) return;
      left -= 1;
      if (left === 0 || !response.ok()) settle(response.status());
    };
    page(person).on('response', onResponse);
    const timer = setTimeout(settle, CREATED_MS, null);
    try {
      await decide(note, person, target);
      const status = await outcome;
      if (status === 429) throw new Error('the server refused the creation: ten a minute from one address. The page says: ' + (await page(person).getByText(/^Too many attempts/).first().innerText({ timeout: 5000 }).catch(() => 'nothing about it')));
    } finally {
      clearTimeout(timer);
      page(person).off('response', onResponse);
      answered();
    }
  }

  // ---------------------------------------------------------------- signing in
  /** The session this person's page holds: its token stays in memory, for reads. */
  const session = (person) => page(person).evaluate(() => {
    const held = localStorage.getItem('auth_token');
    if (!held) return null;
    const { sub, accountStatus } = JSON.parse(atob(held.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return { pass: held, wallet: sub, accountStatus };
  });
  async function signedIn(person, { after = null } = {}) {
    let held = null;
    await expect.poll(async () => {
      held = await session(person);
      return !!held && held.pass !== after && held.wallet === people[person].keys.publicKey();
    }, { message: person + ' to be signed in', timeout: SEEN_MS }).toBe(true);
    people[person].session = held.pass;
    return held.accountStatus;
  }
  /** Keeps this person's next sign-in on its way until it is let go. */
  async function holdSignIn(person) {
    let arrive;
    let letGo;
    const arrived = new Promise((done) => (arrive = done));
    const released = new Promise((done) => (letGo = done));
    await page(person).route('**/auth/sep10/verify', async (route) => {
      arrive();
      await released;
      await route.continue();
    }, { times: 1 });
    return { arrived, letGo };
  }

  const doorHands = {
    async sign_in(step, note) {
      const { person } = step;
      await go(person, '/create');
      const connect = await see(on(person, 'gift-connect'), 'the button to connect a wallet');
      const status = await pace.accountLook(async () => {
        await decide(note, person, connect);
        return signedIn(person);
      });
      const onLedger = person !== 'Noor';
      expect(status, 'what the server knows of the wallet').toBe(onLedger ? 'active' : 'pending activation');
      await see(on(person, 'gift-send'), 'the form to send a gift');
      note.observed = onLedger ? 'signed in; the wallet is on the ledger' : 'signed in with a wallet that is not on the ledger yet';
    },
    async two_at_the_door(step, note) {
      const two = step.people;
      for (const person of two) await go(person, '/create');
      const held = await Promise.all(two.map(holdSignIn));
      for (const person of two) await decide(note, person, await see(on(person, 'gift-connect'), 'the button to connect a wallet'));
      await Promise.all(held.map(({ arrived }) => arrived));
      const statuses = await pace.accountLook(() => {
        held.forEach(({ letGo }) => letGo());
        return Promise.all(two.map((person) => signedIn(person)));
      });
      expect([...statuses].sort(), 'one of two wallets is checked when both sign in within a second').toEqual(['active', 'not checked']);
      unchecked = two[statuses.indexOf('not checked')];
      note.observed = 'both were signed in; the wallet of ' + unchecked + ' was not checked';
    },
    async sign_in_again(step, note) {
      const again = unchecked;
      note.person = again;
      await go(again, '/contacts');
      const why = await see(page(again).getByRole('status').filter({ hasText: 'your wallet was not checked' }), 'the page to say that the wallet was not checked');
      note.said = await textOf(why);
      const before = people[again].session;
      const status = await pace.accountLook(async () => {
        await decide(note, again, page(again).getByRole('button', { name: 'Check wallet again' }));
        return signedIn(again, { after: before });
      });
      expect(status, 'what the server knows of the wallet after the second sign-in').toBe('active');
      await expect(why, 'the sentence to go away').toHaveCount(0, { timeout: SEEN_MS });
      await go(again, '/create');
      note.observed = 'signed in once more, and the wallet was checked';
    },
    async verify_name(step, note) {
      const { person } = step;
      const { username } = people[person];
      record.keepOut(username);
      await go(person, '/settings');
      await (await see(on(person, 'name-input'), 'the field for a username')).fill(username);
      await press(person, on(person, 'name-confirm'));
      await pace.accountLook(async () => {
        await decide(note, person, on(person, 'name-reserve'));
        await expect(on(person, 'your-name'), 'the username to be theirs').toHaveText(username, { timeout: SEEN_MS });
      });
      await press(person, on(person, 'name-lookup-switch'));
      note.said = await textOf(await see(page(person).getByText('Full name lookup on'), 'the username to be findable'));
      await go(person, '/create');
      note.observed = 'the username is theirs and can be found';
    },
  };

  // ---------------------------------------------------------------- a gift to one person
  const giftOf = (step) => gifts.get(step.gift.project);
  const keep = (gift, of) => {
    gifts.set(gift.project, of);
    record.project(gift.project, of.id);
  };
  /** The thank-yous a person has, as the server holds them. */
  const thanksOf = async (person) => (await helper.read(person, '/api/notifications?type=thank_you&limit=50')).data.recentNotifications;
  /** What the bell in this person's header says: how many alerts are unread. */
  const bellSays = async (person) => Number(/(\d+) unread/.exec((await page(person).locator('button[aria-label^="Notifications, "]').getAttribute('aria-label')) ?? '')?.[1] ?? NaN);
  const unread = async (person) => (await helper.read(person, '/api/notifications')).data.totalUnread;

  /** The recipient has collected on the page that is open, and sees it paid. */
  async function paid(person, note) {
    const receipt = on(person, 'claim-receipt');
    await expect(receipt, 'the payment to be confirmed').toHaveAttribute('data-status', 'confirmed', { timeout: PAID_MS });
    note.said = (await textOf(receipt)).split('\n')[0];
    note.observed = "confirmed on the recipient's own page";
  }
  /** The link in the one email that came since then. It stays in memory. */
  async function passOf(person, since) {
    const pass = await mail.waitForPass(people[person].email, since);
    if (!pass) throw new Error('waited for the email with the link, and it did not come');
    return pass;
  }
  async function collectPass(person, pass, note) {
    await go(person, '/claim-pass/' + pass);
    await type(person, await see(on(person, 'wallet-address-input'), 'the field for the wallet'), people[person].keys.publicKey());
    await decide(note, person, on(person, 'claim-confirm'));
    mailed.push(pass);
  }
  async function takeBack(person, id, note) {
    const refunds = async () => (await helper.read(person, '/api/outbox/projects/' + id + '/payouts')).payouts.filter(({ kind, status: now }) => kind === 'REFUND' && now === 'confirmed').length;
    const before = await refunds();
    await goOnce(person, '/studio/projects/' + id);
    await press(person, await see(on(person, 'refund-unspent'), 'the button to take the money back'));
    await decide(note, person, on(person, 'refund-confirm'));
    const status = on(person, 'refund-status');
    await expect.poll(refunds, { message: 'the refund to be paid', timeout: PAID_MS, intervals: [2000] }).toBe(before + 1); // a second refund: the page still shows the first
    await expect(status, 'the refund to be confirmed').toHaveAttribute('data-status', 'confirmed', { timeout: SEEN_MS });
    note.said = await textOf(status);
    note.observed = 'the page says that the money went back';
  }

  const giftHands = {
    /** Create: one press makes the gift, asks the wallet, pays and sends. */
    async send_gift(step, note) {
      const { gift, person } = step;
      const p = page(person);
      const since = new Date();
      const text = words(person);
      await goOnce(person, '/create');
      const another = p.getByRole('button', { name: 'Send another gift' });
      await see(on(person, 'gift-send').or(another), 'the form to send a gift');
      if (await another.isVisible()) await press(person, another);
      await see(on(person, 'gift-send'), 'the form to send a gift');
      await on(person, 'gift-delivery').selectOption(gift.kind === 'bound' ? 'wallet' : 'email');
      await on(person, 'gift-amount').fill(String(GIFT_XLM));
      const to = people[gift.to];
      if (gift.kind === 'email') await on(person, 'gift-email').fill(to.email);
      else if (to.username) {
        await press(person, on(person, 'gift-use-username'));
        await on(person, 'gift-username').fill(to.username);
        await press(person, on(person, 'gift-lookup'));
        await see(on(person, 'name-confirmation'), 'the username to be found');
      } else await on(person, 'gift-wallet').fill(to.keys.publicKey());
      if (gift.kind === 'bound') await on(person, 'gift-recipient-name').fill(gift.to);
      await on(person, 'gift-sender-name').fill(text.senderName);
      await on(person, 'gift-note').fill(text.note);
      if (gift.minutes === 60) await p.getByLabel('Link expires in').selectOption({ label: '1 hour' });
      const of = { note: text.note, since };
      if (gift.kind === 'email') {
        await createInTurn(note, person, on(person, 'gift-send'));
        const sent = await see(on(person, 'gift-sent'), 'the gift to be emailed', PAID_MS);
        note.said = (await textOf(sent)).split('\n')[0];
      } else {
        await press(person, on(person, 'gift-send'));
        await expect(on(person, 'bound-confirm-wallet'), "the recipient's wallet, to check before sending").toHaveText(to.keys.publicKey());
        await createInTurn(note, person, on(person, 'bound-confirm-send'));
        const invitation = await see(on(person, 'gift-invitation'), 'the invitation to be created', PAID_MS);
        note.said = await textOf(invitation.getByRole('heading'));
        of.path = new URL(await textOf(invitation.getByTestId('bound-share-link'))).pathname;
      }
      of.id = (await on(person, 'gift-studio-link').getAttribute('href')).split('/').pop();
      keep(gift, of);
      note.observed = gift.kind === 'email' ? 'paid once and emailed' : 'paid once; the sender has a link to share';
    },

    // Noor makes hers in Studio, where paying is a step of its own that she can decline.
    async create(step, note) {
      const { gift, person } = step;
      const text = words(person);
      if (gift.kind === 'standard') {
        await prepare(person, text, note);
        await expect(on(person, 'funding-amount-due'), 'one total for the two gifts').toHaveText(new RegExp('^\\s*' + GIFT_XLM * gift.to.length + '(\\.0+)?\\s*XLM\\s*$'));
        keep(gift, { id: drafts.get(person).id, note: text.note });
        note.observed = 'the draft is two gifts now, with one total due and nothing paid';
        return;
      }
      const id = await newProject(person, note, 'Gift for ' + gift.to, GIFT_XLM);
      const to = people[gift.to].keys.publicKey();
      await press(person, await see(on(person, 'recipients-mode-wallet'), 'the way to add a recipient by wallet'));
      await on(person, 'wallet-recipient-address').fill(to);
      await on(person, 'wallet-recipient-name').fill(gift.to);
      await on(person, 'wallet-recipient-amount').fill(String(GIFT_XLM));
      await press(person, on(person, 'wallet-recipient-review'));
      await expect(on(person, 'bound-confirm-wallet'), "the recipient's wallet, to check").toHaveText(to);
      await press(person, on(person, 'bound-confirm-send'));
      await expect(page(person).getByRole('dialog'), 'the recipient to be added').toHaveCount(0, { timeout: SEEN_MS });
      await prepare(person, text);
      keep(gift, { id, note: text.note });
      note.observed = 'the gift is due and nothing is paid';
    },
    async decline(step, note) {
      const { person } = step;
      const wallet = people[person].keys.publicKey();
      const before = await ledger.balance(wallet);
      browsers.declineNext(person);
      await decide(note, person, on(person, 'fund-with-wallet'));
      note.said = await textOf(await see(page(person).getByText(/^You declined the payment/), 'the page to say that the payment was declined'));
      await expect(on(person, 'funding-status'), 'the gift to be unpaid still').toHaveText(/Not funded/);
      expect((await ledger.balance(wallet)) === before, 'nothing left the wallet').toBe(true);
      await expect(on(person, 'fund-with-wallet'), 'the button to pay').toBeEnabled();
      note.outcome = 'refused';
      note.observed = 'the page says so, nothing left the wallet, and Fund with wallet can be pressed again';
    },
    async fund(step, note) {
      await fund(step.person, note);
    },
    async send(step, note) {
      const { gift, person } = step;
      if (gift.kind === 'standard') {
        giftOf(step).since = new Date();
        await decide(note, person, on(person, 'standard-send'));
        note.said = await textOf(await see(page(person).getByText(new RegExp('^Sent ' + gift.to.length + ' gifts')), 'the page to say that the gifts were sent'));
        await go(person, '/create');
        note.observed = 'the page says that ' + gift.to.length + ' gifts were sent';
        return;
      }
      await press(person, on(person, 'standard-send'));
      await expect(on(person, 'bound-confirm-wallet'), "the recipient's wallet, to check before sending").toHaveText(people[gift.to].keys.publicKey());
      await decide(note, person, on(person, 'bound-confirm-send'));
      note.said = await textOf(await see(page(person).getByText(/^Invitation created for 1 wallet/), 'the invitation to be created'));
      giftOf(step).path = new URL(await textOf(await see(on(person, 'bound-share-link'), 'the link to share'))).pathname;
      await go(person, '/create');
      note.observed = 'sent once; the sender has a link to share';
    },

    async open(step, note) {
      const { person } = step;
      const of = giftOf(step);
      await go(person, of.path);
      await see(on(person, 'bound-gift-collect'), 'the gift, ready to collect');
      await expect(on(person, 'bound-gift-wallet'), "the recipient's own wallet").toHaveText(people[person].keys.publicKey());
      await see(page(person).getByText(of.note), "the sender's words");
      await expect(on(person, 'claim-receipt'), 'no receipt before the gift is collected').toHaveCount(0);
      note.observed = "the gift, the sender's words and Collect are there, and nothing was collected by looking";
    },
    async leave(step, note) {
      await go(step.person, '/create');
      note.observed = 'on Create again; nothing was collected';
    },
    open_again: (step, note) => giftHands.open(step, note),
    async collect(step, note) {
      const { gift, person } = step;
      const of = giftOf(step);
      if (gift.kind === 'bound') {
        await goOnce(person, of.path);
        await decide(note, person, await see(on(person, 'bound-gift-collect'), 'the gift, ready to collect'));
      } else {
        await collectPass(person, await passOf(person, of.since), note);
      }
      await paid(person, note);
    },
    async reply(step, note) {
      const { gift, person } = step;
      const text = 'Thank you, from ' + person + ', number ' + ++notes;
      record.keepOut(text);
      giftOf(step).thanks = text;
      const before = (await thanksOf(gift.from)).length;
      await press(person, await see(on(person, 'thanks-open'), 'the offer to send a thank-you'));
      await press(person, page(person).getByRole('button', { name: 'Write my own' }));
      await on(person, 'thanks-note').fill(text);
      await decide(note, person, on(person, 'thanks-send'));
      const sentAt = Date.now();
      note.said = (await textOf(await see(on(person, 'thanks-sent'), 'the thank-you to be sent'))).split('\n')[0];
      const thanks = await thanksOf(gift.from);
      expect([thanks.length, thanks[0].read], 'one new thank-you for the sender').toEqual([before + 1, false]);
      // The points and unlocked designs ring the same bell, so its number is compared with the server's at that moment.
      await expect.poll(async () => (await bellSays(gift.from)) === (await unread(gift.from)), { message: "the sender's bell to count it", timeout: SEEN_MS }).toBe(true);
      note.observed = "saved once; the sender's bell counts it, on the page they had open, " + Math.round((Date.now() - sentAt) / 1000) + ' s after the press';
    },
    async cancel(step, note) {
      const { person } = step;
      await go(person, '/studio/projects/' + giftOf(step).id);
      await press(person, await see(on(person, 'bound-record-cancel'), 'the button to cancel the gift'));
      await decide(note, person, on(person, 'bound-record-cancel-confirm'));
      await expect(on(person, 'bound-record-status'), 'the gift to be cancelled').toHaveText('Cancelled, not collected', { timeout: SEEN_MS });
      note.said = await textOf(on(person, 'bound-record-expiry'));
      note.observed = 'the record says that it was cancelled and not collected';
    },
    async refund(step, note) {
      await takeBack(step.person, giftOf(step).id, note);
      await go(step.person, '/create');
    },
    async cancelled_seen(step, note) {
      const { person } = step;
      await go(person, giftOf(step).path);
      note.said = await textOf((await see(on(person, 'bound-gift-unavailable'), 'the page to say that the gift is gone')).getByText('It was cancelled before it was collected.'));
      await expect(on(person, 'bound-gift-collect'), 'nothing to collect').toHaveCount(0);
      note.observed = 'it says that it was cancelled, and offers nothing to collect';
    },
    async pass_expiry(step, note) {
      const { person } = step;
      const { path } = giftOf(step);
      const { expiresAt } = await helper.read(person, '/api/bound-gifts/' + path.split('/').pop());
      await world.moveClock(Date.parse(expiresAt) + 60_000);
      await go(person, path);
      await expect(on(person, 'claim-receipt'), 'the receipt, after the expiry').toHaveAttribute('data-status', 'confirmed', { timeout: SEEN_MS });
      note.observed = 'its expiry has passed; the page still shows it as collected and paid';
    },
  };

  /** The words on the gift, then "Prepare funding": the project shows what is due. */
  async function prepare(person, text, note = null) {
    await on(person, 'standard-note').fill(text.note);
    await on(person, 'standard-sender-name').fill(text.senderName);
    const button = on(person, 'standard-prepare-funding');
    await (note ? decide(note, person, button) : press(person, button));
    await expect(on(person, 'funding-status'), 'the amount due').toHaveText(/Not funded/, { timeout: SEEN_MS });
  }
  async function fund(person, note, button = 'fund-with-wallet') {
    await decide(note, person, on(person, button));
    const status = on(person, 'funding-status');
    await expect(status, 'the project to be funded').toHaveText(/^\s*Funded\s*$/, { timeout: PAID_MS });
    note.said = await textOf(status);
    note.observed = 'one press, and the page says that it is funded';
  }

  // ---------------------------------------------------------------- Studio
  /** The whole choice, as Tab would reach it, and not only its heading. */
  const addNow = (person) => page(person).getByRole('dialog').locator('.np-card').filter({ has: page(person).getByRole('heading', { name: 'Add Now' }) });
  /** The New Project wizard, for a project with a list of recipients. It opens the project with "Add recipients" open. */
  async function newProject(person, note, name, budget) {
    await go(person, '/studio/projects');
    await press(person, await see(on(person, 'wizard-open').first(), 'the button for a new project'));
    await press(person, await see(on(person, 'wizard-kind-standard'), 'the kinds of project'));
    await type(person, on(person, 'wizard-name'), name);
    await type(person, on(person, 'wizard-budget'), String(budget));
    await press(person, on(person, 'wizard-next'));
    await press(person, await see(addNow(person), 'the choice to add recipients now'));
    await createInTurn(note, person, on(person, 'wizard-submit'));
    await page(person).waitForURL(/\/studio\/projects\/[^/?#]+\?addRecipients=1/, { timeout: SEEN_MS });
    return new URL(page(person).url()).pathname.split('/').pop();
  }

  // ---------------------------------------------------------------- Aura Points
  const auraPanel = (person) => page(person).getByRole('region', { name: 'Aura Points' });
  const holoBlue = (person) => auraPanel(person).locator('[data-testid="aura-design"][data-skin-id="holoBlue"]');
  async function openAura(person) {
    if (!(await auraPanel(person).isVisible())) await press(person, page(person).getByRole('button', { name: /^Aura Points/ }).filter({ has: on(person, 'aura-points') }));
    await see(auraPanel(person).getByTestId('aura-panel-points'), 'the panel with the points');
  }
  const auraHands = {
    async aura_locked(step, note) {
      const { person } = step;
      await goOnce(person, '/create');
      await openAura(person);
      await expect(on(person, 'aura-points'), 'no points yet').toHaveText('0');
      await expect(holoBlue(person), 'Holo Blue to be locked').toHaveAttribute('data-unlocked', 'false');
      await page(person).keyboard.press('Escape');
      note.observed = 'no points, and Holo Blue is locked';
    },
    async aura_unlocked(step, note) {
      const { person } = step;
      const since = Date.now();
      await expect(on(person, 'aura-points'), 'the points of the confirmed gift').toHaveText('10', { timeout: SEEN_MS });
      const seconds = Math.round((Date.now() - since) / 1000);
      await openAura(person);
      await expect(holoBlue(person), 'Holo Blue to be unlocked').toHaveAttribute('data-unlocked', 'true');
      await press(person, holoBlue(person));
      note.said = (await textOf(await see(on(person, 'skin-newly-unlocked'), 'the studio page to say that the design is unlocked'))).split('\n')[0];
      await decide(note, person, page(person).getByRole('region', { name: 'Customize skin' }).getByRole('button', { name: 'Use for this gift' }));
      await expect(page(person).getByRole('combobox', { name: 'Skin' }).locator('option:checked'), 'her next gift to have the design').toHaveText(/^Holo Blue/, { timeout: SEEN_MS });
      await expect(on(person, 'gift-lock-reason'), 'nothing to stand in its way').toHaveCount(0);
      note.observed = 'ten points on the page she had open, after ' + seconds + ' s; Holo Blue is unlocked, and it is on her next gift, which she does not send';
    },
  };

  // ---------------------------------------------------------------- thank-yous, contacts and drafts
  /** The row of a project in the list, by the name a person hears. */
  const rowOf = (person, name) => page(person).getByRole('row', { name: 'Open project ' + name });
  const studioHands = {
    async all_thanks(step, note) {
      const { person } = step;
      await goOnce(person, '/create');
      const panel = page(person).locator('div', { has: page(person).getByRole('heading', { name: 'Notifications' }) }).last();
      await press(person, page(person).locator('button[aria-label^="Notifications, "]'));
      const shown = await see(panel, 'the bell to open').then(() => on(person, 'bell-item').count());
      await press(person, page(person).getByRole('link', { name: 'All thank-yous' }));
      const rows = on(person, 'thank-you-item');
      await expect(rows, 'six thank-yous').toHaveCount(6, { timeout: SEEN_MS });
      await decide(note, person, rows.last());
      await expect(on(person, 'thank-you-text'), 'the first thank-you, from Maya').toHaveText(giftOf(step).thanks, { timeout: SEEN_MS });
      note.said = await textOf(on(person, 'thank-you-detail').getByRole('heading'));
      await page(person).keyboard.press('Escape');
      await expect(rows.last(), 'the first one to be marked as opened').toContainText('Opened', { timeout: SEEN_MS });
      note.observed = shown + ' alerts in the bell, six thank-yous in the list; the first one opens and is marked as opened';
    },
    async contacts(step, note) {
      const { person } = step;
      const p = page(person);
      await go(person, '/contacts');
      await press(person, await see(p.getByText('Import Contacts from CSV'), 'the part to import contacts'));
      const csv = ['name,email,wallet,tags', ...['Maya', 'Lee', 'Ari'].map((name) => [name, people[name].email, people[name].keys.publicKey(), 'volunteers'].join())].join('\n');
      await p.getByLabel('Contacts to import, as CSV').fill(csv);
      await decide(note, person, p.getByRole('button', { name: 'Import Contacts' }));
      const result = await see(on(person, 'contacts-import-result'), 'the page to say what was imported');
      await expect(result, 'all three to be stored').toContainText('Imported 3 of 3 rows', { timeout: SEEN_MS });
      note.said = (await textOf(result)).split('\n')[0];
      note.observed = 'three contacts stored from the file';
    },
    async draft_create(step, note) {
      const { person } = step;
      const name = person + "'s draft " + run;
      drafts.set(person, { id: await newProject(person, note, name, GIFT_XLM * 2), name });
      note.observed = 'a draft, with the list of recipients open';
    },
    async draft_save(step, note) {
      const { person } = step;
      const draft = drafts.get(person);
      // Maya's draft is the one that becomes two gifts; the others name two people each and are never sent.
      const names = person === 'Maya' ? ['Noor', 'Ari'] : ['Maya', 'Jules', 'Noor', 'Ari'].filter((name) => name !== person).slice(0, 2);
      draft.saved = person === 'Sam' ? world.recipientsFile : names.map((name) => ({ name, email: people[name].email, amount: String(GIFT_XLM) }));
      if (person === 'Sam') { // from a file, as organizers do
        await press(person, await see(on(person, 'recipients-mode-csv'), 'the way to add recipients from a file'));
        await on(person, 'csv-input').fill(['name,email,amount', ...draft.saved.map(({ name, email, amount }) => [name, email, amount].join())].join('\n'));
      } else {
        await press(person, await see(on(person, 'recipients-mode-manual'), 'the way to type recipients in'));
        for (const { name, email, amount } of draft.saved) {
          await type(person, on(person, 'manual-name'), name);
          await type(person, on(person, 'manual-email'), email);
          await type(person, on(person, 'manual-amount'), amount);
          await press(person, on(person, 'manual-add'));
        }
      }
      await decide(note, person, on(person, 'recipients-submit'));
      await expect(page(person).getByRole('dialog'), 'the recipients to be stored').toHaveCount(0, { timeout: SEEN_MS });
      await expect(on(person, 'recipient-row'), 'the recipients in the project').toHaveCount(draft.saved.length, { timeout: SEEN_MS });
      note.observed = draft.saved.length + ' recipients' + (person === 'Sam' ? ', from a file' : ', typed in');
    },
    async draft_close(step, note) {
      const { person } = step;
      await decide(note, person, page(person).getByRole('button', { name: 'Back to Projects' }));
      const row = await see(rowOf(person, drafts.get(person).name), 'the draft in the list of projects');
      await expect(row, 'the draft to be a draft').toContainText(/draft/i);
      note.observed = 'the list of projects shows it as a draft';
    },
    async draft_reopen(step, note) {
      const { person } = step;
      const draft = drafts.get(person);
      await pace.roomForStudio(STUDIO_PAGE_READS);
      await decide(note, person, rowOf(person, draft.name));
      const rows = on(person, 'recipient-row');
      await expect(rows, 'the recipients as they were saved').toHaveCount(draft.saved.length, { timeout: SEEN_MS });
      const shown = await rows.allInnerTexts();
      for (const { name, email, amount } of draft.saved) expect(shown.some((text) => [name, email, amount + ' XLM', 'Not sent yet'].every((part) => text.includes(part))), 'each recipient is there as saved, not sent yet').toBe(true);
      await expect(on(person, 'funding-status'), 'nothing is asked for or paid').toHaveCount(0);
      if (person !== 'Maya') await go(person, '/create');
      note.observed = draft.saved.length + ' recipients as they were saved, nothing sent or paid';
    },
  };

  // ---------------------------------------------------------------- Sam's two campaigns
  /** The wizard's two last steps for an event: its times on the rig's clock, its tickets. Ends on the project, ready to be funded. */
  async function setUpEvent(person, note, event, { redemptionDays, creations }) {
    const startAt = new Date(Math.floor(world.rigNow().getTime() / MINUTE) * MINUTE);
    event.endAt = new Date(startAt.getTime() + HOUR);
    const p = page(person);
    await expect(on(person, 'wizard-timezone'), "the wizard's time zone").toHaveText('UTC', { timeout: SEEN_MS });
    for (const [end, at] of [['start', startAt], ['end', event.endAt]]) {
      await on(person, 'wizard-' + end + '-date').fill(at.toISOString().slice(0, 10));
      await on(person, 'wizard-' + end + '-time').fill(at.toISOString().slice(11, 16));
    }
    await on(person, 'wizard-pool-size').fill(String(EVENT_GUESTS));
    await on(person, 'wizard-amount').fill(String(GIFT_XLM));
    await on(person, 'wizard-grace').fill('0');
    await p.locator('div', { hasText: /^Redemption Window \(days\)/ }).last().locator('input').fill(String(redemptionDays));
    await p.getByLabel('After the event only').check();
    await press(person, on(person, 'wizard-next'));
    await on(person, 'wizard-code-count').fill(String(EVENT_GUESTS));
    await createInTurn(note, person, on(person, 'wizard-submit'), creations);
    await expect(on(person, 'funding-status'), 'the event, waiting for its money').toHaveText(/Not funded/, { timeout: SEEN_MS });
    event.id = new URL(p.url()).pathname.split('/').pop();
    const tickets = on(person, 'ticket-row');
    await expect(tickets, 'three tickets').toHaveCount(EVENT_GUESTS, { timeout: SEEN_MS });
    event.codes = await tickets.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-code')));
    record.keepOut(...event.codes);
  }
  const eventHands = {
    async event_create(step, note) {
      const { person } = step;
      const event = {};
      await go(person, '/studio/projects');
      await press(person, await see(on(person, 'wizard-open').first(), 'the button for a new project'));
      await press(person, await see(on(person, 'wizard-kind-qr'), 'the kinds of project'));
      await on(person, 'wizard-name').fill('Volunteer Night A ' + run);
      await on(person, 'wizard-budget').fill(String(GIFT_XLM * EVENT_GUESTS));
      await press(person, on(person, 'wizard-next'));
      await setUpEvent(person, note, event, { redemptionDays: 5, creations: 2 });
      events.set(step.event, event);
      record.project('P15', event.id);
      note.observed = 'three tickets, nothing funded yet';
    },
    /** The first of two approvals: his USDC becomes exactly the XLM due, in his own wallet. The event is funded only by the second. */
    async event_convert(step, note) {
      const { person } = step;
      const wallet = people[person].keys.publicKey();
      const before = await ledger.usdc(wallet);
      await press(person, await see(on(person, 'funding-source-usdc'), 'the choice to pay from USDC'));
      await press(person, await see(on(person, 'usdc-get-quote'), 'the offer of a quote'));
      const most = /(\d+\.\d{7}) USDC/.exec(await textOf(await see(on(person, 'usdc-max'), 'the quote, with the most USDC it can cost')))[1];
      await decide(note, person, on(person, 'usdc-convert'));
      const converted = await see(on(person, 'usdc-converted'), 'the XLM to arrive in his own wallet', PAID_MS);
      note.said = (await textOf(converted.getByRole('heading').first())).replace(/^.* arrived in your wallet\. /, '');
      await expect(on(person, 'funding-status'), 'the event, still waiting for its money').toHaveText(/Not funded/);
      expect(before - (await ledger.usdc(wallet)) <= stroops(most), 'no more USDC was spent than the quote showed').toBe(true);
      events.get(step.event).converted = true;
      note.observed = 'the page says that the XLM is in his wallet and the event still needs funding; no more USDC was spent than the quote showed';
    },
    event_fund: (step, note) => fund(step.person, note, events.get(step.event).converted ? 'usdc-fund-event' : 'fund-with-wallet'),
    async event_open(step, note) {
      const { person } = step;
      await decide(note, person, on(person, 'activate-project'));
      const badge = on(person, 'event-window-badge');
      await expect(badge, 'the event to be open').toHaveText('Open', { timeout: SEEN_MS });
      note.said = await textOf(on(person, 'event-window-message'));
      await go(person, '/create');
      note.observed = 'the page says that it is open';
    },
    async event_claim(step, note) {
      const { person } = step;
      await go(person, '/qr-claim?code=' + events.get(step.event).codes[0]);
      await type(person, await see(on(person, 'wallet-address-input'), 'the field for the wallet'), people[person].keys.publicKey());
      await decide(note, person, on(person, 'claim-confirm'));
      await paid(person, note);
    },
    async event_save_spot(step, note) {
      const { person } = step;
      const event = events.get(step.event);
      const since = new Date();
      await go(person, '/qr-claim?code=' + event.codes[1]);
      await press(person, await see(on(person, 'save-my-spot'), 'the offer to save a spot'));
      await on(person, 'save-my-spot-email').fill(people[person].email);
      await decide(note, person, on(person, 'save-my-spot-submit'));
      const saved = await see(on(person, 'spot-saved'), 'the spot to be saved');
      note.said = await textOf(saved.getByRole('heading').first());
      event.spot = await passOf(person, since);
      note.observed = 'one place is held, and the link is in the mail';
    },
    async event_close(step, note) {
      const { person } = step;
      await go(person, '/studio/projects/' + events.get(step.event).id);
      await press(person, await see(on(person, 'end-event'), 'the button to end the event'));
      await decide(note, person, on(person, 'end-event-confirm'));
      await expect(on(person, 'event-window-badge'), 'the event to be over').toHaveText('Ended', { timeout: SEEN_MS });
      note.said = await textOf(on(person, 'event-window-message'));
      note.observed = 'the page says that the host ended it';
    },
    async event_refund(step, note) {
      await takeBack(step.person, events.get(step.event).id, note);
      if (step.keys[0].endsWith(':2')) await go(step.person, '/create');
    },
    async event_over(step, note) {
      await world.moveClock(events.get(step.event).endAt.getTime() + MINUTE);
      note.observed = 'the end of the event has passed';
    },
    async event_collect_spot(step, note) {
      await collectPass(step.person, events.get(step.event).spot, note);
      await paid(step.person, note);
    },
    async event_run_again(step, note) {
      const { person } = step;
      const p = page(person);
      const before = events.get('EA');
      await go(person, '/studio/projects/' + before.id);
      await press(person, await see(on(person, 'run-again'), 'the button Run it again'));
      await on(person, 'run-again-name').fill('Volunteer Night B ' + run);
      await decide(note, person, on(person, 'run-again-create'));
      await p.waitForURL((url) => /^\/studio\/projects\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith('/' + before.id), { timeout: SEEN_MS });
      const id = new URL(p.url()).pathname.split('/').pop();
      events.set(step.event, { id });
      record.project('P16', id);
      note.said = await textOf(await see(on(person, 'draft-unfinished').getByRole('paragraph').first(), 'the new draft to say that its event is not set up'));
      for (const testId of ['ticket-row', 'payout-row', 'funding-status', 'fund-with-wallet', 'refund-unspent']) await expect(on(person, testId), 'nothing of the first campaign in the draft').toHaveCount(0);
      const text = await p.locator('main').innerText();
      const old = [before.id, ...before.codes, before.spot, people.Maya.keys.publicKey(), people.Maya.email, people.Lee.email];
      expect(old.some((one) => text.includes(one)), 'something of the first campaign is on the page').toBe(false);
      note.observed = 'a draft of its own, with no ticket, payment, person or money of the first campaign on it';
    },
    async event_set_up(step, note) {
      const { person } = step;
      const event = events.get(step.event);
      const { id } = event;
      await press(person, on(person, 'draft-finish'));
      const next = on(person, 'wizard-next');
      await see(on(person, 'wizard-timezone').or(on(person, 'wizard-name')), 'the wizard to open');
      if (!(await on(person, 'wizard-timezone').isVisible())) await press(person, next);
      await setUpEvent(person, note, event, { redemptionDays: 1, creations: 1 }); // the draft is a project already: only its event is made
      expect(event.id === id, 'the draft itself was completed, not another project').toBe(true);
      expect(event.codes.some((code) => events.get('EA').codes.includes(code)), 'a ticket of the first campaign came back').toBe(false);
      note.observed = 'its own dates and three new tickets';
    },
    async event_spot_expires(step, note) {
      const { person } = step;
      const { spot } = events.get(step.event);
      const { expiresAt } = await helper.read(null, '/api/qr/passes/' + spot);
      await world.moveClock(Date.parse(expiresAt) + MINUTE);
      await go(person, '/claim-pass/' + spot);
      note.said = await textOf(await see(page(person).getByText(/^This Claim Pass expired on/), 'the page to say that the spot has expired'));
      await expect(on(person, 'claim-confirm'), 'nothing to collect').toHaveCount(0);
      note.observed = 'the page says that it expired, and offers nothing to collect';
    },
  };

  // ---------------------------------------------------------------- the day after
  /** What a person has in front of them: their projects as listed, their points, their thank-yous and which of them were opened. */
  async function screenOf(person) {
    await go(person, '/studio/projects');
    await see(on(person, 'projects-empty').or(page(person).getByRole('row', { name: /^Open project/ })).first(), 'the list of projects');
    const projects = (await page(person).getByRole('row', { name: /^Open project/ }).allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim()).sort();
    await go(person, '/activity');
    const list = await see(on(person, 'thank-you-list'), 'the list of thank-yous');
    await expect(list.getByTestId('thank-you-item').or(list.getByText('No thank-yous yet')).first(), 'the thank-yous to be read').toBeVisible({ timeout: SEEN_MS });
    const thanks = (await list.getByTestId('thank-you-item').allInnerTexts()).map((text) => (/Opened/.test(text) ? 'opened' : 'new'));
    await expect(on(person, 'aura-points'), 'the points to be read').toHaveText(/^\d+$/, { timeout: SEEN_MS });
    return { projects, thanks, points: await textOf(on(person, 'aura-points')) };
  }
  const seen = {};
  const lastHands = {
    async next_day(step, note) {
      for (const person of Object.keys(people)) seen[person] = await screenOf(person);
      await helper.next_day(step, note);
      note.observed += '; what each of the six sees was read before that';
    },
    async reopen(step, note) {
      const { person } = step;
      await browsers.close(person);
      await browsers.start(person);
      const now = await screenOf(person);
      const before = seen[person];
      expect(now.points, 'the points as they were the day before').toBe(before.points);
      expect(now.thanks, 'the thank-yous as they were the day before, and which were opened').toEqual(before.thanks);
      expect(now.projects.length === before.projects.length && now.projects.every((row, i) => row === before.projects[i]), 'the projects as they were the day before').toBe(true);
      await helper.reopen(step, note);
      note.observed = 'the browser was closed and opened again: ' + now.projects.length + ' projects, ' + now.thanks.length + ' thank-yous and ' + now.points + ' points, as they were the day before';
    },
    async fresh_browser(step, note) {
      const bound = [...gifts.values()].filter(({ path }) => path).map(({ path }) => path);
      const { page: p, close } = await browsers.stranger();
      try {
        for (const path of bound) {
          await p.goto(path);
          await expect(p.getByTestId('bound-gift-waiting'), 'a link alone says only that a gift is waiting').toBeVisible({ timeout: SEEN_MS });
          for (const testId of ['bound-gift-collect', 'claim-receipt', 'gift-thanks']) await expect(p.getByTestId(testId), 'nothing to collect, no receipt, no reply').toHaveCount(0);
        }
        for (const pass of mailed) {
          await p.goto('/claim-pass/' + pass);
          await expect(p.getByTestId('claim-receipt'), 'an emailed gift says that it was collected').toBeVisible({ timeout: SEEN_MS });
          for (const testId of ['claim-confirm', 'thanks-open']) await expect(p.getByTestId(testId), 'nothing to collect and no reply').toHaveCount(0);
        }
      } finally {
        await close();
      }
      await helper.nobodyCan(bound.map((path) => path.split('/').pop()), mailed);
      note.observed = bound.length + ' links to a wallet and ' + mailed.length + ' emailed links: nothing to collect, no reply, no name';
    },
  };

  /** What every act has in common: the presses and the wallet's questions are counted, and a failure keeps its evidence. */
  const payments = () => Object.keys(people).reduce((sum, person) => sum + browsers.asked(person).payment, 0);
  const counted = (hand) => async (step, note) => {
    pressed = 0;
    byKeyboard = step.person === 'Ari' && step.does.startsWith('draft_');
    const before = payments();
    try {
      await hand(step, note);
      if (byKeyboard) note.observed += '; with the keyboard alone';
    } catch (error) {
      await world.keepFinding(note.person ?? step.person, error);
      throw new Error(firstWords(error), { cause: error });
    } finally {
      note.asked_wallet = payments() - before;
    }
  };
  return Object.fromEntries([
    ...BY_REQUEST.map((does) => [does, helper[does]]),
    ...Object.entries({ ...doorHands, ...giftHands, ...auraHands, ...studioHands, ...eventHands, ...lastHands }).map(([does, hand]) => [does, counted(hand)]),
  ]);
}
