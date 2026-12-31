import { describe, it, expect, vi, beforeEach } from 'vitest';

// Hoist mock so it's available when vi.mock factory runs
const mockLoadAccount = vi.hoisted(() => vi.fn());
vi.mock('@stellar/stellar-sdk', () => ({
  Horizon: {
    Server: vi.fn().mockImplementation(() => ({ loadAccount: mockLoadAccount })),
  },
  StrKey: {
    isValidEd25519PublicKey: (key: string) => /^G[A-Z2-7]{55}$/.test(key),
  },
}));

import walletRouter from '../routes/wallet.js';

// Extract the GET handler from the router
function getBalancesHandler() {
  const layer = (walletRouter as any).stack.find(
    (l: any) => l.route?.path === '/balances/:account' && l.route?.methods?.get,
  );
  return layer?.route?.stack[0]?.handle;
}

function mockRes() {
  const res: any = { statusCode: 200, body: null };
  res.status = vi.fn((code: number) => { res.statusCode = code; return res; });
  res.json = vi.fn((data: any) => { res.body = data; return res; });
  return res;
}

describe('GET /api/wallet/balances/:account', () => {
  const VALID_KEY = 'GBZX4364PEPQTDICMIQDZ56K4T75QZCR4NBEYKO6PDRJAHZKGUOJPCXB';
  let handler: any;

  beforeEach(() => {
    vi.clearAllMocks();
    handler = getBalancesHandler();
  });

  it('returns 400 for invalid public key', async () => {
    const req = { params: { account: 'INVALIDKEY' } };
    const res = mockRes();
    const next = vi.fn();

    await handler(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.body.error.code).toBe('INVALID_PUBLIC_KEY');
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 404 when account not found on network', async () => {
    const err: any = new Error('Not Found');
    err.response = { status: 404 };
    mockLoadAccount.mockRejectedValue(err);

    const req = { params: { account: VALID_KEY } };
    const res = mockRes();
    const next = vi.fn();

    await handler(req, res, next);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.body.error.code).toBe('ACCOUNT_NOT_FOUND');
  });

  it('returns 502 when Horizon returns 5xx', async () => {
    const err: any = new Error('Internal Server Error');
    err.response = { status: 503 };
    mockLoadAccount.mockRejectedValue(err);

    const req = { params: { account: VALID_KEY } };
    const res = mockRes();
    const next = vi.fn();

    await handler(req, res, next);

    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.body.error.code).toBe('UPSTREAM_ERROR');
  });

  it('returns 503 when Horizon is unreachable (ECONNREFUSED)', async () => {
    const err: any = new Error('connect ECONNREFUSED');
    err.code = 'ECONNREFUSED';
    mockLoadAccount.mockRejectedValue(err);

    const req = { params: { account: VALID_KEY } };
    const res = mockRes();
    const next = vi.fn();

    await handler(req, res, next);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.body.error.code).toBe('UPSTREAM_UNAVAILABLE');
  });

  it('delegates unexpected errors to next()', async () => {
    const err = new Error('Something unexpected');
    mockLoadAccount.mockRejectedValue(err);

    const req = { params: { account: VALID_KEY } };
    const res = mockRes();
    const next = vi.fn();

    await handler(req, res, next);

    expect(next).toHaveBeenCalledWith(err);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('returns 200 with balances for funded account', async () => {
    mockLoadAccount.mockResolvedValue({
      balances: [
        { asset_type: 'native', balance: '100.5000000' },
        { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: 'GISSUER', balance: '50.0000000' },
      ],
    });

    const req = { params: { account: VALID_KEY } };
    const res = mockRes();
    const next = vi.fn();

    await handler(req, res, next);

    expect(res.body.ok).toBe(true);
    expect(res.body.xlm).toBe('100.5000000');
    expect(res.body.balances).toHaveLength(2);
    expect(res.body.balances[0]).toEqual({ code: 'XLM', issuer: null, balance: '100.5000000' });
    expect(next).not.toHaveBeenCalled();
  });
});
