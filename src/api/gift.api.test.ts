import { afterEach, expect, it, vi } from 'vitest';
import { mockApi } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { createGiftProject } from './gift.api';

afterEach(() => {
  signOutHost();
  vi.unstubAllGlobals();
});

it('a creation key that made another gift is refused in words that say where that gift is and how to go on (review 4, B1)', async () => {
  signInHost();
  mockApi({ 'POST /api/qr/projects': { status: 409, body: { error: 'idempotency_key_reused', message: 'This Idempotency-Key was already used to create a different project' } } });
  await expect(createGiftProject({ name: 'Gift for bob@example.test', budget: '5', idempotencyKey: 'gift-saved-key' })).rejects.toThrow(
    'This gift was started before with another amount or recipient, and that one may already be paid. Look for it under Studio projects first. To send a new gift, press Start over.',
  );
});
