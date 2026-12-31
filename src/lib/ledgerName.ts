/** The ledger the server says it runs on: a page's own `network`, else useAppSettings().network. Null until it has said. */
export type NamedLedger = 'simulated' | 'testnet' | null | undefined;

const NAMES: Record<NonNullable<NamedLedger>, string> = { simulated: 'the local simulation', testnet: 'Stellar' };

/** Beside a price or a rate that this app asked for on Stellar Testnet. The local simulation has sentences of its own: never both. */
export const TESTNET_PRICES = 'Testnet only: Testnet prices are not real and these tokens have no value.';
/** Beside an amount that is on Stellar Testnet, on a guest's page: those pages carry no other label. */
export const TESTNET_MONEY = 'This is Stellar Testnet: its XLM and USDC are test money, which has no real value.';
/** Where a page says that an email went out. The simulation refuses real mail (scripts/rig/lib/launcher.mjs), so nobody should wait for one. */
export const LOCAL_MAIL = 'This is the local simulation: its emails stay in an inbox on the computer that runs it.';

/**
 * Where a payment is, for the middle of a sentence: one on the local simulation is never said to be on Stellar. Null while
 * the ledger is not known, and the sentence then names none ("confirmed"). It takes the server's word only: what the app
 * was built for is a guess, and on the simulation the wrong one.
 */
export const ledgerName = (ledger: NamedLedger): string | null => (ledger ? NAMES[ledger] : null);
