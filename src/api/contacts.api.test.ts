import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { mockApi } from '@/test/apiMocks';
import { deleteContacts, fetchContacts, importContacts, saveContact } from './contacts.api';

const TOKEN = ['e30', btoa(JSON.stringify({ exp: 4102444800 })).replace(/=+$/, ''), 'sig'].join('.');

describe('contacts API', () => {
  beforeEach(() => setSessionToken(TOKEN));
  afterEach(() => {
    clearSessionToken();
    vi.unstubAllGlobals();
  });

  it('sends the Studio session with every contacts call', async () => {
    const api = mockApi({
      'GET /api/contacts': { body: { items: [], total: 0, page: 1, pageSize: 20 } },
      'POST /api/contacts': { body: { id: 'c1', displayName: 'Erin' } },
      'PUT /api/contacts/c1': { body: { id: 'c1', displayName: 'Erin B' } },
      'DELETE /api/contacts': { body: { deleted: 1 } },
      'POST /api/contacts/import': { body: { created: 2 } },
    });
    await fetchContacts({ q: 'er', page: 2, pageSize: 20 });
    await saveContact({ displayName: 'Erin', email: 'erin@example.test' });
    await saveContact({ id: 'c1', displayName: 'Erin B', email: 'erin@example.test' });
    await deleteContacts(['c1']);
    await importContacts('name,email\nErin,erin@example.test');

    expect(api).toHaveBeenCalledTimes(5);
    for (const [, init] of api.mock.calls) {
      expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    }
    expect(String(api.mock.calls[0][0])).toBe('/api/contacts?q=er&page=2&pageSize=20');
  });

  it('explains a duplicate contact in plain words', async () => {
    mockApi({ 'POST /api/contacts': { status: 409, body: { error: 'duplicate_contact' } } });
    await expect(saveContact({ displayName: 'Erin', email: 'erin@example.test' })).rejects.toThrow(
      'A contact with this email or wallet is already in your contacts.',
    );
  });
});
