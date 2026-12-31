import { afterEach, describe, it, expect, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { mockApi } from '@/test/apiMocks';
import { deleteDraftProject, deleteRefusal } from './drafts.api';

const refusal = (status: number, body: Record<string, unknown>) =>
  deleteRefusal(new ApiError({ message: String(body.message ?? body.error), status, code: String(body.error), details: body }));

describe('why a delete was refused, in words', () => {
  it.each([
    [502, { error: 'horizon_unavailable' }, /could not check Stellar for a payment to it/, false],
    [409, { error: 'project_not_deletable', reason: 'deposit_found' }, /cannot be counted \(it came from another wallet\)/, false],
    [409, { error: 'project_not_deletable', reason: 'deposits_unverified' }, /history far enough back/, false],
    [409, { error: 'project_not_deletable', reason: 'funded' }, /^A payment for it was found and recorded, so it was kept\.$/, true],
    [409, { error: 'project_not_deletable', reason: 'gifts_sent' }, /already started/, false],
    // Deposit reservation: a payment the server prepared for it may still arrive, or has reached the ledger.
    [409, { error: 'project_not_deletable', reason: 'payment_in_progress' }, /^A payment for it may still be on its way, so it was kept\. Try again in a few minutes\.$/, false],
    [409, { error: 'project_not_deletable', reason: 'has_money_history' }, /^A payment for it reached Stellar, so it is kept\.$/, false],
  ])('%i %j', (status, body, words, funded) => {
    const result = refusal(status, body);
    expect(result.message).toMatch(words);
    expect(result.funded).toBe(funded);
  });

  it("the two reservation reasons have words of their own, whatever the server's message says", () => {
    const fallback = refusal(409, { error: 'project_not_deletable', reason: 'a reason this page does not know', message: 'server words' }).message;
    for (const reason of ['payment_in_progress', 'has_money_history']) {
      const { message } = refusal(409, { error: 'project_not_deletable', reason, message: 'server words' });
      expect(message, reason).not.toBe(fallback);
      expect(message, reason).not.toContain('server words');
    }
  });

  it('says the draft was just checked and when to try again (429 scan_throttled)', () => {
    expect(refusal(429, { error: 'scan_throttled', message: 'Too soon', retryAfterSeconds: 12 })).toEqual({
      funded: false,
      message: 'It was checked for a payment a moment ago, so it was kept. Try again in 12 seconds.',
    });
    expect(refusal(429, { error: 'scan_throttled' }).message).toMatch(/Try again in 15 seconds/);
  });
});

describe('a delete whose first answer was lost', () => {
  afterEach(() => vi.unstubAllGlobals());
  const asked = (status: number, body: Record<string, unknown>) => {
    mockApi({ 'DELETE /api/qr/projects/proj_1': { status, body } });
    return deleteDraftProject('proj_1');
  };

  it("the server's word that the project is not there means that it is deleted", async () => {
    await expect(asked(404, { error: 'project_not_found', message: 'Project not found' })).resolves.toEqual({ deleted: true, projectId: 'proj_1' });
  });

  it.each([
    [404, {}],
    [403, { error: 'forbidden' }],
    [409, { error: 'project_not_deletable', reason: 'payment_in_progress' }],
    [500, { error: 'internal_error' }],
  ])('any other answer does not: %i %j', async (status, body) => {
    await expect(asked(status, body)).rejects.toBeInstanceOf(ApiError);
  });
});
