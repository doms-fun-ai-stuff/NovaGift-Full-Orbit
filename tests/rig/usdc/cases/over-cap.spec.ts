import { expect } from '@playwright/test';
import { setMarket } from '../support/fixture';
import { askConversion, notice } from '../support/kit';
import { nothing, xlmDown } from '../support/money';
import { approve, quote, rehearse } from './support/case';

/** While the wallet asks, the market moves one unit above the most the organizer agreed to spend. The ledger refuses it and charges one fee. */
const facts = () => nothing({ released: { conversions: 1 }, asked: { conversions: 1 }, handedOver: { conversions: 1 }, onLedger: { failed: 1 }, priceRequests: 1, spent: { xlm: xlmDown(0, 1) } });
rehearse('over-cap', { facts }, async (s) => {
  const { page } = s;
  await quote(s);
  await askConversion(page);
  await setMarket(s.c.rig, { strictReceiveRate: { usdc: '1.2060001', xlm: '6' } });
  await approve(s, 'swap');
  await expect(notice(page)).toHaveAttribute('data-code', 'op_over_source_max', { timeout: 60_000 });
  await expect(notice(page)).toContainText('No USDC was spent.');
  s.mark('over-cap');
  await s.words('Over the maximum');
  await expect(page.getByTestId('usdc-converted')).toHaveCount(0);
  await expect(page.getByTestId('activate-project')).toBeDisabled();
});
