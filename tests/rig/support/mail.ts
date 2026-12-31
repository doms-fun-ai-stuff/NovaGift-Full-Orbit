import type { Rig } from './rig';

/** One captured email as the mail sink lists it (bodies stay in the sink). */
export interface Mail {
  id: string;
  to: string | string[];
  from: string;
  subject: string;
  receivedAt: string;
  links: string[];
}

export interface MailQuery {
  to: string;
  subject?: RegExp;
  since?: Date;
}

const addressedTo = (mail: Mail, to: string) => [mail.to].flat().some((address) => address.toLowerCase().includes(to.toLowerCase()));

/** Messages for one inbox, filtered here as well so the check does not depend on server-side filters. */
export async function listMail(rig: Rig, { to, subject, since }: MailQuery): Promise<Mail[]> {
  const params = new URLSearchParams({ to, ...(since ? { since: since.toISOString() } : {}) });
  const res = await fetch(`${rig.mailSink}/api/messages?${params}`);
  if (!res.ok) throw new Error(`mail sink answered HTTP ${res.status}`);
  const { messages } = (await res.json()) as { messages: Mail[] };
  return messages.filter(
    (m) => addressedTo(m, to) && (!subject || subject.test(m.subject)) && (!since || Date.parse(m.receivedAt) >= since.getTime()),
  );
}

/** Whether the message says each of these things. It is read and compared here, in memory: only true or false leaves this function. */
export async function mailSays(rig: Rig, mail: Mail, says: Record<string, string | RegExp>): Promise<Record<string, boolean>> {
  const res = await fetch(`${rig.mailSink}/api/messages/${encodeURIComponent(mail.id)}`);
  if (!res.ok) throw new Error(`mail sink answered HTTP ${res.status}`);
  const { text = '', html = '' } = (await res.json()) as { text?: string; html?: string };
  const holds = (body: string, what: string | RegExp) => (typeof what === 'string' ? body.includes(what) : what.test(body));
  return Object.fromEntries(Object.entries(says).map(([name, what]) => [name, holds(text, what) && holds(html, what)]));
}

/** Waits until exactly one matching message has arrived and returns it. */
export async function waitForOneMail(rig: Rig, query: MailQuery, timeoutMs = 60_000): Promise<Mail> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await listMail(rig, query);
    if (found.length > 1) throw new Error(`expected one email to ${query.to} matching ${query.subject}, got ${found.length}`);
    if (found.length === 1) return found[0];
    if (Date.now() > deadline) throw new Error(`no email to ${query.to} matching ${query.subject} within ${timeoutMs / 1000}s`);
    await new Promise((done) => setTimeout(done, 1000));
  }
}
