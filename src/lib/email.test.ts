import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { incompleteEmailHint, isEmail } from './email';

/** The server's own check: every route that takes an address uses zod's email rule. */
const serverAccepts = (text: string) => z.string().email().safeParse(text.trim()).success;

describe('the email check the forms share', () => {
  // Found in the browser: the form let these through and the server then refused
  // them, after a project had been created, with a message that named no field.
  it.each([
    ['a dot at the end (pasted from the end of a sentence)', 'name@inbox.test.'],
    ['a doubled dot in the domain', 'name@inbox..test'],
    ['a dot at the start', '.name@inbox.test'],
    ['a dot just before the @', 'name.@inbox.test'],
    ['a doubled dot in the name', 'na..me@inbox.test'],
    ['a dot just after the @', 'name@.inbox.test'],
  ])('refuses %s', (_what, address) => {
    expect(serverAccepts(address)).toBe(false); // the premise: the server refuses it
    expect(isEmail(address)).toBe(false);
  });

  it('agrees with the server on every address in a table of ordinary, odd and broken ones', () => {
    const addresses = [
      'name@example.com', ' name@example.com ', 'NAME@EXAMPLE.COM', 'first.last@example.co.uk', 'first+tag@example.com', "o'neil@example.org",
      'a_b-c@sub-domain.example.org', 'x@y.zz', '1@2.co',
      '', ' ', 'name', 'name@', '@example.com', 'name@example', 'name@localhost', 'name example@x.org', 'name@exa mple.org', 'a@b@c.org',
      'name@example.c', 'name@example.c0m', 'name@-example.com', 'name@exam_ple.com', 'name@[192.168.1.1]', 'näme@example.com',
      'name@exämple.com', 'name!@example.com', 'name@example.com,', 'name@example.com;other@example.com', '<name@example.com>', "name'@example.com",
      'name@example..com', 'name@example.com.', '.name@example.com', 'name.@example.com', 'na..me@example.com', 'name@.example.com',
    ];
    for (const address of addresses) expect([address, isEmail(address)], JSON.stringify(address)).toEqual([address, serverAccepts(address)]);
  });

  it('still hints only at an address that looks finished but is not', () => {
    expect(incompleteEmailHint('')).toBeNull();
    expect(incompleteEmailHint('gue')).toBeNull(); // half-typed: no hint yet
    expect(incompleteEmailHint('guest@example')).toMatch(/full email address/);
    expect(incompleteEmailHint('guest@example.com.')).toMatch(/full email address/);
    expect(incompleteEmailHint('guest@example.com')).toBeNull();
  });
});

describe("the gift form's refusal of an address", () => {
  it('names the field and the likely mistake when an address is mistyped, and asks for it when it is missing', async () => {
    const { emailProblem } = await import('./giftForm');
    expect(emailProblem('')).toBe("Enter the recipient's email address.");
    expect(emailProblem('   ')).toBe("Enter the recipient's email address.");
    for (const typo of ['name@inbox.test.', 'name@inbox..test', 'name@inbox']) {
      expect(emailProblem(typo), typo).toBe('Recipient email: this address cannot be used. Check it for a typo, such as a dot at the end or two dots together.');
    }
    expect(emailProblem(' name@inbox.test ')).toBeNull();
  });
});
