import { describe, it, expect, vi, afterEach } from 'vitest';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { editStartWords, runProjectAgain, startBlank } from './runAgain.api';

const ANSWER = {
  project: {
    id: 'draft_1', name: 'Second round', kind: 'QR_EVENT', ownerWallet: 'G-HOST',
    startsFrom: { presentation: null, note: null, senderName: null, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: null },
  },
};

describe('runProjectAgain', () => {
  afterEach(() => {
    signOutHost();
    vi.unstubAllGlobals();
  });

  it('posts the name to the project, signed in, with the key that makes a repeat harmless, and answers the stored draft', async () => {
    signInHost();
    const api = mockApi({ 'POST /api/qr/projects/proj_1/run-again': { body: ANSWER } });
    expect(await runProjectAgain('proj_1', 'Second round', 'again-key-1')).toEqual(ANSWER);
    expect(requestsOf(api)).toEqual([{ key: 'POST /api/qr/projects/proj_1/run-again', body: { name: 'Second round' } }]);
    const headers = new Headers(api.mock.calls[0][1]?.headers);
    expect(headers.get('Idempotency-Key')).toBe('again-key-1');
    expect(headers.get('Authorization')).toMatch(/^Bearer /);
  });

  it('explains a refusal in words: a project that is not this wallet\'s, and a press already used under another name', async () => {
    signInHost();
    mockApi({
      'POST /api/qr/projects/proj_1/run-again': [
        { status: 404, body: { error: 'project_not_found', message: 'Project not found' } },
        { status: 409, body: { error: 'idempotency_key_reused', message: 'This Idempotency-Key was already used to create a different project' } },
      ],
    });
    await expect(runProjectAgain('proj_1', 'Second round', 'again-key-1')).rejects.toThrow(/not found for the wallet you are signed in with/);
    await expect(runProjectAgain('proj_1', 'Other name', 'again-key-1')).rejects.toThrow(/already made from this press/);
  });

  it('startBlank asks the server to empty what a draft starts from, signed in, and words its refusal', async () => {
    signInHost();
    const api = mockApi({
      'DELETE /api/qr/projects/draft_1/run-again': [{ body: { cleared: true } }, { status: 409, body: { error: 'not_a_draft', message: 'x' } }],
    });
    expect(await startBlank('draft_1')).toEqual({ cleared: true });
    expect(new Headers(api.mock.calls[0][1]?.headers).get('Authorization')).toMatch(/^Bearer /);
    await expect(startBlank('draft_1')).rejects.toThrow(/no longer a draft/);
  });

  it('editStartWords sends the two words the host typed and answers the stored start; a refusal carries the server\'s own sentence', async () => {
    signInHost();
    const stored = { ...ANSWER.project.startsFrom, note: 'Thank you all.', senderName: 'The desk' };
    const api = mockApi({
      'PATCH /api/qr/projects/draft_1/run-again': [
        { body: { startsFrom: stored } },
        { status: 400, body: { error: 'words_not_reusable', reason: 'private_detail', message: 'A message or a signature can hold plain words only: no number, address, link or payment reference. Change it, or leave it out.' } },
      ],
    });
    expect(await editStartWords('draft_1', { note: 'Thank you all.', senderName: 'The desk' })).toEqual({ startsFrom: stored });
    expect(requestsOf(api)).toEqual([{ key: 'PATCH /api/qr/projects/draft_1/run-again', body: { note: 'Thank you all.', senderName: 'The desk' } }]);
    expect(new Headers(api.mock.calls[0][1]?.headers).get('Authorization')).toMatch(/^Bearer /);
    await expect(editStartWords('draft_1', { note: 'See you at 6.', senderName: null })).rejects.toThrow(/plain words only: no number, address, link or payment reference/);
  });
});
