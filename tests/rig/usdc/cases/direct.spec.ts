import { expect } from '@playwright/test';
import { payButton, theOneAsking, walletAsks } from '../support/kit';
import { conversionRequests, fundedInXlm } from '../support/money';
import { activate, approve, budget, funded, rehearse } from './support/case';

/** XLM only, on a rig without funding from USDC: an impatient double click asks the wallet once. */
rehearse('direct', { facts: fundedInXlm }, async (s) => {
  await s.words('Before paying');
  await payButton(s.page).dblclick();
  await walletAsks(s.page, 'payment');
  await theOneAsking(s.c.windows);
  await approve(s, 'deposit');
  await funded(s);
  await activate(s);
  await budget(s, { funded: 6, paid: 0, reserved: 0, available: 6, refunded: 0 });
  expect(conversionRequests(s.c), 'paying with XLM asks nothing about a conversion').toEqual([]);
});
