// Simulator only. All invite links and device grants stay in memory.
import { randomUUID } from 'node:crypto';
import { host, bodyOf, post, create, message, rig, base, check } from '../event-mode/fixture.mjs';
import { releaseEvent } from '../event-mode/guards.mjs';

export const samples = [
  {
    name: 'After Hours',
    venue: 'The Listening Room, Toronto',
    accessLabel: 'VIP admission',
    entrance: 'Rooftop entrance',
    passArtwork: 0,
    passPerk: 'The DJ set list · Blue Hour / Night Drive / Last Light',
  },
  {
    name: 'Solstice',
    venue: 'Jardin Lumière, Montréal',
    accessLabel: 'Garden ticket',
    entrance: 'West garden gate',
    passArtwork: 2,
    passPerk: 'Your sunset walk · Meet at the reflecting pool at 7:15 PM.',
  },
  {
    name: 'Orbit Club',
    venue: 'Satellite Hall, Vancouver',
    accessLabel: 'Member pass',
    entrance: 'Members entrance',
    passArtwork: 3,
    timeZone: 'America/Vancouver',
    passPerk: 'Members session · Artist Q&A in the mezzanine at 9:00 PM.',
  },
];

export async function invite(owner, options, email, confirmed = true, name = 'Maya Chen') {
  const event = await create(owner, {
    ...options,
    endsAt: new Date(Date.now() + 86400000).toISOString(),
    rsvpUntil: new Date(Date.now() + 82800000).toISOString(),
  });
  const path = '/events/' + event.id;
  const result = bodyOf(
    await owner(path + '/invite', { rows: [{ email, name }], confirmed, preview: false }),
    'invite'
  );
  check(result.created === 1, 'one private invitation');
  const receipt = await message(email);
  check(new URL(receipt.link).searchParams.get('event') === event.id, 'message belongs to event');
  return {
    event,
    path,
    ...receipt,
    open: async () =>
      bodyOf(await post('/guest/open', { invite: receipt.invite }), 'private exchange'),
    door: async (gate) =>
      bodyOf(await owner(path + '/devices', { gate, operator: 'Local staff' }), 'gate'),
    release: () =>
      releaseEvent(event.id, async (suffix) =>
        bodyOf(await owner(path + '/' + suffix, {}), 'release')
      ),
  };
}

export async function remember(session, cookie) {
  const res = await fetch(rig.web + base + '/guest/wallet', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ session, action: 'remember' }),
  });
  check(res.ok, 'save sample to private device');
  const value = res.headers.get('set-cookie');
  check(
    value && value.includes('HttpOnly') && value.includes('SameSite=Strict'),
    'private device cookie'
  );
  await res.json();
  return value;
}

export async function collection(walkthrough = true) {
  const owner = await host();
  const email = 'audience-' + randomUUID() + '@inbox.test';
  const all = [];
  let cookie;
  for (const i of [2, 1, 0]) {
    const ticket = await invite(owner, samples[i], email, i !== 0 || !walkthrough);
    all.unshift(ticket);
    if (i !== 0 || !walkthrough) {
      const { session } = await ticket.open();
      cookie = await remember(session, cookie?.split(';')[0]);
    }
  }
  return {
    owner,
    email,
    all,
    cookie,
    close: async () => {
      for (const item of all) await item.release();
    },
  };
}
