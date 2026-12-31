import { chromium, devices, type Browser, type BrowserContext, type Page, type Request } from '@playwright/test';
import type { Ticket } from '../../support/api';
import { pressNecessaryOnly } from '../../../../scripts/rehearsal/lib/privacy-notice.mjs';
import { gotoClaim, redactClaimLinks } from '../../support/claim-links';
import type { Rig } from '../../support/rig';

/**
 * The guests of a crowd run: each has a phone-sized browser of their own, a ticket of their own and a wallet address
 * of their own, and does what the page asks: opens the link, answers the privacy banner, types the address, presses
 * Claim, and waits for the receipt. Told to wait by a limit, a guest waits as the page says and presses again.
 *
 * 3D is off in these browsers (hundreds of software-drawn previews would measure this machine, not the app), so the
 * page shows its own flat picture. The times of a press and of what the screen says are taken inside the page.
 */
const BROWSERS = 8;
const A_MINUTE = 60_000;

export interface Guest {
  ticket: string;
  wallet: string;
  ticketId: string;
  url: string;
  address: string;
  existed: boolean;
  openedAt?: number;
  readyAt?: number;
  presses: number;
  /** Claims the server answered with "wait": status, code and sentence. */
  toldToWait: string[];
  /** The last answer to a claim: "200", or the status and code of a refusal. */
  answer: string;
  sentAt?: number;
  answeredAt?: number;
  /** Taken inside the page. */
  pressedAt?: number;
  onScreenAt?: number;
  confirmedAt?: number;
  saysUsdc?: boolean;
  problem: string;
  page?: Page;
  context?: BrowserContext;
}

export interface GuestRequest {
  ticket: string;
  kind: string;
  method: string;
  sentAt: number;
  answeredAt: number | null;
  status: number;
  error: string;
  message: string;
  limit: string;
}

/** What a request is, without the ticket code in its path. */
export function kindOf(method: string, pathname: string): string {
  if (pathname === '/api/qr/claim') return 'claim';
  if (pathname === '/api/qr/payout-options') return 'payout options';
  if (/^\/api\/qr\/[\w-]{6,10}$/.test(pathname) && !/\/(settings|projects)$/.test(pathname)) return 'read ticket';
  return method + ' ' + pathname.replace(/\/[\w-]{16,}(?=\/|$)/g, '/<id>');
}

export class Phones {
  readonly requests: GuestRequest[] = [];
  readonly outside = new Set<string>();
  private reading: Array<Promise<void>> = [];
  private constructor(
    private readonly rig: Rig,
    readonly browsers: Browser[],
  ) {}

  static async start(rig: Rig): Promise<Phones> {
    const args = ['--disable-gpu', '--disable-software-rasterizer', '--disable-3d-apis', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'];
    return new Phones(rig, await Promise.all(Array.from({ length: BROWSERS }, () => chromium.launch({ args, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined }))));
  }

  /** Counts a phone's requests to the app, and names every other host it asks for (which finds none: see start). */
  private watch(context: BrowserContext, guest: Guest) {
    const note = async (request: Request) => {
      const url = new URL(request.url());
      if (!/^https?:/.test(url.protocol)) return;
      if (url.hostname !== '127.0.0.1') return void this.outside.add(url.host);
      if (!url.pathname.startsWith('/api/')) return;
      const kind = kindOf(request.method(), url.pathname);
      const timing = request.timing();
      const response = request.failure() ? null : await request.response().catch(() => null);
      const refused = response && response.status() >= 400 ? await response.text().catch(() => '') : '';
      let body: { error?: string; message?: string } = {};
      try {
        body = refused ? JSON.parse(refused) : {};
      } catch {
        body = { message: refused };
      }
      const sentAt = timing.startTime > 0 ? timing.startTime : Date.now();
      const answeredAt = response && timing.responseEnd > 0 ? sentAt + timing.responseEnd : null;
      this.requests.push({ ticket: guest.ticket, kind, method: request.method(), sentAt, answeredAt, status: response?.status() ?? 0, error: request.failure()?.errorText ?? body.error ?? '', message: (body.message ?? '').slice(0, 160), limit: response?.headers()['ratelimit-policy'] ?? '' });
      if (kind !== 'claim') return;
      guest.sentAt ??= sentAt;
      if (answeredAt) guest.answeredAt = answeredAt;
    };
    const later = (request: Request) => void this.reading.push(note(request).catch(() => {}));
    context.on('requestfinished', later);
    context.on('requestfailed', later);
  }

  /** The guest opens the ticket, types the address and looks at the page for a second: the Claim button is there to be pressed. */
  async open(guest: Guest): Promise<void> {
    guest.openedAt = Date.now();
    const number = Number(guest.ticket.slice(1));
    guest.context = await this.browsers[number % this.browsers.length].newContext({ ...devices['Pixel 5'], baseURL: this.rig.web, reducedMotion: 'reduce' });
    this.watch(guest.context, guest);
    await guest.context.addInitScript(() => {
      const times: { pressed?: number; receipt?: number; confirmed?: number } = {};
      (window as unknown as { crowdTimes: typeof times }).crowdTimes = times;
      document.addEventListener('click', (event) => {
        if ((event.target as Element | null)?.closest?.('[data-testid="claim-confirm"]')) times.pressed ??= Date.now();
      }, true);
      new MutationObserver(() => {
        const receipt = document.querySelector('[data-testid="claim-receipt"]');
        if (!receipt) return;
        times.receipt ??= Date.now();
        if (receipt.getAttribute('data-status') === 'confirmed') times.confirmed ??= Date.now();
      }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-status'] });
    });
    const page = (guest.page = await guest.context.newPage());
    page.setDefaultTimeout(3 * A_MINUTE);
    await gotoClaim(page, guest.url, { timeout: 3 * A_MINUTE, waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Necessary Only' }).waitFor(); // as long as a crowded server takes
    await pressNecessaryOnly(page); // a press can be lost while the page above the notice still grows
    await page.getByTestId('claim-amount').filter({ hasText: /^3 XLM$/ }).waitFor();
    await page.getByTestId('wallet-address-input').fill(guest.address);
    // Nobody presses in the instant the address is typed. In this second the page asks what this wallet can be paid in,
    // so every guest of every run causes the same requests, whether the crowd waits for the press together or not.
    await page.waitForTimeout(1_000);
    await page.locator('[data-testid="claim-confirm"]:enabled').waitFor();
    guest.readyAt = Date.now();
  }

  /** The guest presses Claim and stays until the receipt says that the payment is confirmed, or the claim is refused. */
  async claim(guest: Guest): Promise<void> {
    const page = guest.page!;
    const enabled = page.locator('[data-testid="claim-confirm"]:enabled');
    for (;;) {
      const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/qr/claim', { timeout: 2 * A_MINUTE }).then(
        async (r) => ({ status: r.status(), ...(r.status() === 200 ? {} : ((await r.json().catch(() => ({}))) as { error?: string; message?: string })) }),
        () => null,
      );
      guest.presses += 1;
      await enabled.click();
      const answer = await answered;
      guest.answer = answer ? [answer.status, answer.error].filter(Boolean).join(' ') : 'none within two minutes';
      if (!answer || answer.status === 200) break; // without an answer the page itself looks what became of the claim
      if (![429, 503].includes(answer.status) || guest.presses >= 10) return;
      guest.toldToWait.push([answer.status, answer.error, answer.message].filter(Boolean).join(' '));
      await page.waitForTimeout(answer.status === 503 ? 5_000 : 1_000);
      await enabled.waitFor({ timeout: 6 * A_MINUTE }); // the page counts the wait down and gives the button back
    }
    await page.getByTestId('claim-receipt').first().waitFor({ timeout: 10 * A_MINUTE });
    await page.locator('[data-testid="claim-receipt"][data-status="confirmed"]').first().waitFor({ timeout: 15 * A_MINUTE });
  }

  /** Runs one guest's part; what stops a guest is written down and stops nobody else. */
  async guard(guest: Guest, part: () => Promise<void>): Promise<void> {
    try {
      await part();
    } catch (error) {
      guest.problem = redactClaimLinks(String((error as Error).message)).replace(/\bG[A-Z2-7]{55}\b/g, '<account>').split('\n')[0].slice(0, 200);
    }
  }

  /** What each page took down by itself, and whether it says USDC. */
  async readTimes(guests: Guest[]): Promise<void> {
    await Promise.all(this.reading);
    await Promise.all(guests.filter((g) => g.page).map(async (guest) => {
      const seen = await guest.page!.evaluate(() => ({ ...(window as unknown as { crowdTimes: { pressed?: number; receipt?: number; confirmed?: number } }).crowdTimes, usdc: /USDC/.test(document.body.innerText) })).catch(() => null);
      if (!seen) return;
      Object.assign(guest, { pressedAt: seen.pressed, onScreenAt: seen.receipt, confirmedAt: seen.confirmed, saysUsdc: seen.usdc });
    }));
  }

  async close(): Promise<void> {
    await Promise.all(this.browsers.map((browser) => browser.close().catch(() => {})));
  }
}

export const guestOf = (ticket: Ticket, address: string, number: number, existed: boolean): Guest => ({
  ticket: 't' + String(number).padStart(3, '0'), wallet: 'w' + String(number).padStart(3, '0'), ticketId: ticket.id, url: ticket.url, address, existed, presses: 0, toldToWait: [], answer: '', problem: '',
});
