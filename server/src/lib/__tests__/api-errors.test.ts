import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { INTERNAL_ERROR, failureSummary, validationFailed } from '../api-errors.js';

describe('error bodies and log lines', () => {
  it('names the first invalid field in a person-readable message', () => {
    const parsed = z.object({ budget: z.string().regex(/^\d+$/, 'Invalid budget format') }).safeParse({ budget: 'abc' });
    if (parsed.success) throw new Error('expected a validation error');
    const body = validationFailed(parsed.error);
    expect(body).toMatchObject({ error: 'validation_failed', message: 'budget: Invalid budget format' });
    expect(body.details).toHaveLength(1);
    expect(INTERNAL_ERROR.message).toMatch(/try again/);
  });

  it('logs one line: the kind, the code and the cause, without a stack or the refused row', () => {
    const prismaLike = Object.assign(
      new Error(
        'Invalid `tx.outbox.create()` invocation in\n/app/server/src/routes/qr.ts:962:23\n\n→ 962 await tx.outbox.create(\n' +
          'ConnectorError(PostgresError { code: "23514", message: "violates check constraint", detail: Some("Failing row contains (job, QR_PAYOUT, {\\"amount\\": \\"3\\"})"), hint: None })'
      ),
      { name: 'PrismaClientUnknownRequestError', code: 'P2010' }
    );
    const line = failureSummary(prismaLike);
    expect(line).toMatch(/^PrismaClientUnknownRequestError P2010: ConnectorError/);
    expect(line).toContain('violates check constraint');
    expect(line).toContain('detail: <omitted>');
    expect(line).not.toContain('Failing row');
    expect(line).not.toContain('\n');
    expect(failureSummary('plain text\nsecond line')).toBe('plain text');
  });
});
