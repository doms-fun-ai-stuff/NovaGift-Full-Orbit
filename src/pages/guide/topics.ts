import type { AppSettings } from '@/api/settings.api';
import { familyNames } from '@/components/gift/editions';
import { defaults, expiryChoices } from '@/contexts/PreferencesContext.helpers';
import type { NetworkKind } from '@/hooks/useNetworkName';
import { studio3D } from '@/lib/presentation';
import { formatXlm } from '@/lib/stellarAmount';

type Entry = [title: string, body: string];

export interface GuideTopic {
  id: 'start' | 'send' | 'wallet' | 'open' | 'thanks' | 'refund' | 'projects' | 'events' | 'again' | 'contacts' | 'studio' | 'aura';
  label: string;
  title: string;
  steps: Entry[];
  questions: Entry[];
  action: string;
  destination: string;
  tip: string;
}

/** What the Guide takes from the server (useAppSettings): what is switched on, the amounts, the points, the network. */
export type GuideFacts = Pick<AppSettings, 'boundGifts' | 'verifiedNames' | 'studioUsdcFunding' | 'minGiftAtomic' | 'newWalletMinAtomic' | 'pointsPerGift'> & {
  /** Null until the server has named it: the build's own guess is not told to anyone as a fact. */
  network: { kind: NetworkKind; label: string } | null;
};

/** "a, b or c" */
const list = (items: string[], last = 'or') => items.slice(0, -1).join(', ') + ' ' + last + ' ' + items[items.length - 1];
/** Leaves out what is not offered on this server. */
const only = (offered: unknown, ...entries: Entry[]) => (offered ? entries : []);

/**
 * The topics of the Guide, for this server as it is running now. Every sentence is a promise about the
 * application: change it here when the application changes. A label in curly quotes is the name of a button or a
 * field, and a test looks each one up in the pages (Guide.test.tsx).
 */
export function guideTopics({ boundGifts, verifiedNames, studioUsdcFunding, minGiftAtomic, newWalletMinAtomic, pointsPerGift, network }: GuideFacts): GuideTopic[] {
  const names = boundGifts && verifiedNames;
  const usual = expiryChoices.find(({ id }) => Number(id) === defaults.expiryMinutes)?.label;

  const start: GuideTopic = {
    id: 'start',
    label: 'Start here',
    title: 'Your wallet and the network',
    steps: [
      ['Get a wallet', 'A wallet is an app that holds your money and pays only when you agree. NovaGift works with Stellar wallets, such as Varial (formerly Freighter) and xBull.'],
      ['Connect it', 'Press “Connect wallet” at the top right (on a phone, the round green button), or “Connect your wallet to send” on the gift form.'],
      ['Approve the sign-in', 'Your wallet asks you to approve a message. This shows that the wallet is yours. It is not a payment.'],
    ],
    questions: [
      [
        'Which network is this?',
        !network
          ? 'NovaGift runs on a Stellar network. You find its name in Settings.'
          : network.label + '.' + (network.kind === 'mainnet' ? '' : ' Gifts here move test money, which has no real value.'),
      ],
      ['What is XLM?', 'XLM is the money of the Stellar network. ' + (studioUsdcFunding ? 'You pay for your gifts in XLM. An event in Studio can also be paid from USDC.' : 'You pay for every gift in XLM.')],
      ...only(
        network?.kind === 'testnet',
        ['How do I get test XLM?', 'It is free. A Stellar service called Friendbot gives it out for testing.'],
        ['My wallet is on another network. What do I do?', 'Switch it to Testnet in the settings of the wallet. In Varial, open Settings, then Network, and choose Test Net. Then try again here.']
      ),
      ['Can NovaGift take money from my wallet?', 'No. Your wallet has to approve each payment.'],
      ['Do I need a wallet to receive a gift?', 'You need a wallet address, because the money goes there. For a gift sent by email you do not have to sign in.'],
    ],
    action: 'Create a gift',
    destination: '/',
    tip: 'NovaGift never asks for the secret phrase of your wallet. Do not type it into any page.',
  };

  const send: GuideTopic = {
    id: 'send',
    label: 'Send by email',
    title: 'Send a gift by email',
    steps: [
      ['Set up the gift', 'Enter the amount in XLM and choose how long the link works. You can also choose a design.'],
      ['Say who it is for', 'Enter the email of your recipient and your own name. You can add a short message.'],
      ['Pay once', 'You approve one payment in your wallet. Then we email your recipient a personal link to collect the gift.'],
    ],
    questions: [
      ['Who can collect the gift?', 'Anyone who has the link. We email it only to the address you enter, so check that address before you send. A gift can be collected once.'],
      ['Does my recipient need a wallet?', 'Yes, to receive the money. They can read the email first and get a wallet after that, while the link still works.'],
      [
        'How long does the link work?',
        'You choose: ' + list(expiryChoices.map(({ label }) => label)) + '. A new gift starts with ' + usual + ', unless you set another default in Settings.',
      ],
      ...only(minGiftAtomic, [
        'What is the smallest gift?',
        formatXlm(minGiftAtomic) +
          '.' +
          (newWalletMinAtomic ? ' A wallet that has never been used can only collect a gift of ' + formatXlm(newWalletMinAtomic) + ' or more.' : ''),
      ]),
      ['What if nobody collects it?', 'The money does not come back by itself. After the link expires, you take it back on the gift’s page in Projects.'],
      ['Can I cancel a gift I sent by email?', 'NovaGift has no button for that. The link works until the gift is collected or the link expires. If nobody collects it by then, you can take the money back on the gift’s page in Projects.'],
      ['Where is the gift I sent?', 'In Projects. Each gift has its own page there, with the payment and what became of the gift.'],
    ],
    action: 'Send a gift',
    destination: '/',
    tip: 'Choose “Preview recipient experience” to see how your gift opens. Nothing is sent.',
  };

  const wallet: GuideTopic = {
    id: 'wallet',
    label: 'Send to a wallet',
    title: 'Send a gift to one wallet',
    steps: [
      ['Choose “To a wallet”', 'You find it on the gift form, under “How it reaches them”.'],
      ['Enter the wallet', 'Paste the Stellar address of your recipient. It starts with G and has 56 characters.' + (names ? ' Or look them up by their username.' : '')],
      ['Check, pay and share', 'You see the whole address once more before you pay. Then you get a link to share yourself. We do not email it.'],
    ],
    questions: [
      ['Who can open the gift?', 'Only the wallet you sent it to. Its owner signs in with that wallet. Anyone else who opens the link only learns that a gift is waiting.'],
      ['How do I share the link?', 'Use “Copy link” or “Share on Telegram”. The link stays the same, so you can share it again.'],
      ['Can I cancel it?', 'Yes, until it is collected. Open it in Projects and choose “Cancel this gift”. Then take the money back on the same page.'],
      ['What if my recipient loses the wallet?', 'Then nobody can collect the gift. You can take the money back after you cancel the gift, or after it expires.'],
      ...only(
        names,
        ['What is a username?', 'A name that the owner of a wallet reserved in NovaGift. Type the exact name and you see the wallet it belongs to.'],
        ['Does a username prove who someone is?', 'No. “Verified” means only that the wallet itself reserved the name. Ask the person which username is theirs.'],
        ['How do I get a username?', 'Reserve one in Settings. Others can find it only after you turn on the lookup there. You cannot change the name later.']
      ),
    ],
    action: 'Open the gift form',
    destination: '/',
    tip: 'Ask your recipient to copy the address in their wallet and send it to you. Do not type it by hand.',
  };

  const open: GuideTopic = {
    id: 'open',
    label: 'Collect a gift',
    title: 'Collect a gift you received',
    steps: [
      ['Open your link', 'It is in the email you received' + (boundGifts ? ', or in a message from the sender' : '') + '. You can also paste it on the page “Open a gift”.'],
      [
        'Enter your wallet address',
        'The money goes to this address. Make sure it is yours, because a Stellar payment cannot be reversed.' +
          (boundGifts ? ' For a gift to your wallet you enter no address: you sign in with that wallet.' : ''),
      ],
      ['Wait for the payment', 'The page tells you when Stellar has confirmed it. Then the money is in your wallet.'],
    ],
    questions: [
      ['I have no wallet yet. What can I do?', network?.kind === 'simulated'
        ? 'This is the local simulation, and a wallet app does not show its gifts, so there is nothing to install. On the page of the gift, choose “Use my connected wallet”: it fills in a temporary test wallet.'
        : `Install a Stellar wallet, such as Varial (formerly Freighter). ${network?.kind === 'testnet' ? 'In Varial, open Settings, then Network, and choose Test Net. ' : ''}Then open the link again and enter your address. Do this before the link expires.`],
      [
        'Do I have to sign in or pay?',
        'Not for a gift sent by email. You enter an address, and you pay nothing.' +
          (boundGifts ? ' For a gift to your wallet you sign in with that wallet, which is not a payment.' : ''),
      ],
      [
        'Who else can collect my gift?',
        'Anyone who has the link from your email, so do not forward it. A gift can be collected once.' +
          (boundGifts ? ' A gift to your wallet can only be collected with that wallet.' : ''),
      ],
      ...only(newWalletMinAtomic, [
        'Why can my new wallet not collect a small gift?',
        'A wallet that has never been used needs a gift of at least ' + formatXlm(newWalletMinAtomic) + '. Use a wallet that already holds XLM, or ask the sender for a larger gift.',
      ]),
      ...only(boundGifts, ['Why does the page only say that a gift is waiting?', 'That gift was sent to one wallet. Sign in with that wallet to open it. No other wallet can.']),
      ['The link has expired. What now?', 'The gift can no longer be collected. Ask the sender for a new one.'],
      ['Can I see my receipt again?', 'Yes. Open the same link again.' + (boundGifts ? ' For a gift to your wallet, also sign in with that wallet.' : '')],
    ],
    action: 'Open a gift',
    destination: '/open',
    tip: 'At an event, scan the QR code on your ticket with the camera of your phone.',
  };

  const thanks: GuideTopic = {
    id: 'thanks',
    label: 'Thank-yous',
    title: 'Send or read a thank-you',
    steps: [
      ['Collect your gift', 'Your receipt offers a thank-you after Stellar has confirmed the payment.'],
      ['Write a note', 'Choose “Send a thank-you”. Pick a ready note, or write your own with up to 240 characters.'],
      ['Send it', 'The sender finds it in NovaGift. You can send one note for each gift, and you cannot change it later.'],
    ],
    questions: [
      [
        'Why do I not see the offer?',
        'It is there when the gift was sent to you alone, or when you collected it at an event or with a saved spot.' +
          (boundGifts
            ? ' Use the browser where you collected it. For a gift to your wallet, sign in with that wallet.'
            : ' You also need the browser where you collected it.'),
      ],
      ['Where do I read a thank-you?', 'Open the bell at the top of the page, or go to Activity. Sign in with the wallet that sent the gift.'],
      ['Who can read my note?', 'Only the wallet that sent the gift, after it has signed in.'],
      ['Does a thank-you send money?', 'No. It is only a note.'],
    ],
    action: 'See your thank-yous',
    destination: '/activity#thank-yous',
    tip: 'You do not have to send a thank-you. The gift is yours either way.',
  };

  const refund: GuideTopic = {
    id: 'refund',
    label: 'Take money back',
    title: 'Take back money that was not used',
    steps: [
      ['Open the gift or the project', 'You find both in Projects.'],
      ['Choose “Take back”', 'The button names the amount. It is everything that nobody has collected and that is not held for someone.'],
      ['Confirm the amount', 'The money goes to the wallet that made the gift or the project. The page tells you when Stellar has confirmed it.'],
    ],
    questions: [
      ['Does the money come back by itself?', 'No. You always take it back yourself.'],
      ['When can I take back a gift nobody collected?', 'After its link expires.' + (boundGifts ? ' You can cancel a gift to a wallet before that.' : '')],
      ['When can I take back money from an event?', 'After you choose “End event”. Money for a saved spot stays held until the guest collects it, the spot expires or you choose “Release spot”.'],
      ['Can I take back a gift that was collected?', 'No. Its money is committed to the recipient, also while the payment is on its way. Look under “Payouts” on the page of the gift or the project: it has arrived when the payment is “Confirmed”.'],
      ['What if the amount changes while I confirm?', 'Then that request is cancelled and nothing is taken back. If something is left that you can take back, you see the new amount and confirm again.'],
      ['Why is there no button?', 'There is nothing to take back now, an earlier refund is still on its way, or the event has not ended yet.'],
    ],
    action: 'Find it in Projects',
    destination: '/studio/projects',
    tip: 'There is no hurry. The money stays with the project until you take it back.',
  };

  const projects: GuideTopic = {
    id: 'projects',
    label: 'Projects',
    title: 'Send gifts to several people',
    steps: [
      ['Start a project', 'In Projects, choose “Create your first project” if the list is empty or “+ New Project” otherwise, then choose “Standard Gift”. Enter a name and a budget.'],
      ['Add your recipients', 'Paste a list, type them in, or pick them “From contacts”. Each person can get a different amount.'],
      [
        'Pay once, then send',
        'Choose “Prepare funding” and pay the total with one payment. Then send the gifts. We email a personal link to ' +
          (boundGifts ? 'everyone you added by email. For a gift to a wallet, you share the link yourself.' : 'each person.'),
      ],
    ],
    questions: [
      [
        'Who can collect each gift?',
        'Anyone who has the link from the email. A wallet address beside an email is only for your records.' +
          (boundGifts ? ' A gift added with “To a wallet” is different: only that wallet can collect it.' : ''),
      ],
      ['Can I change the list later?', 'Yes, until you send the first gift. If the total changes after you prepared the funding, choose “Prepare funding again”.'],
      ['Can I choose the design?', 'Yes, when you make the project. Everyone in the project gets the same design.'],
      ['Can I add a message?', 'Yes. One message and one signature go to everyone in the project.'],
      ['How long do the links work?', 'You choose when you send: 1, 3, 7, 14 or 30 days. It starts at 7 days, whatever default you set in Settings.'],
      ['How do I see who collected a gift?', 'Open the project. The list shows what became of each gift.'],
      ['What if someone does not collect?', 'After the link expires, you can take that money back on the project’s page.'],
    ],
    action: 'Open Projects',
    destination: '/studio/projects',
    tip: 'Start a pasted list with the line “name,email,amount”. Then write one person on each line.',
  };

  const events: GuideTopic = {
    id: 'events',
    label: 'Events',
    title: 'Give gifts at an event',
    steps: [
      ['Create the event', 'In Projects, choose “Create your first project” if the list is empty or “+ New Project” otherwise, then choose “QR Event”. Set the dates, the number of gifts and the amount of each one.'],
      ['Pay and open it', 'Pay for all the gifts with one payment. Then choose “Activate event”. Before that, no guest can collect.'],
      ['Hand out the tickets', 'Choose “Download all PNGs” to get the tickets as pictures, or email a ticket to a guest. Each ticket has its own QR code.'],
    ],
    questions: [
      ...only(studioUsdcFunding, ['Can I pay for an event from USDC?', 'Yes, in a demo with its throwaway test wallet. Under “Pay from”, choose “USDC on Stellar”. Your wallet asks you twice, or signs by itself where the demo does not ask: once to turn USDC into the XLM that is still needed, and once to pay the event with it.']),
      ['How does a guest collect?', 'They scan the QR code and enter their wallet address. They do not sign in. Each ticket works once.'],
      ['Who can use a ticket?', 'Whoever has it. Give each guest their own ticket, and do not post a ticket online.'],
      ['When can guests collect?', 'From the start to the end of the event. You can add up to 120 minutes after the end when you create the event.'],
      ['What if a guest has no wallet yet?', 'During the event they can choose “Save My Spot” and enter their email. We hold the ticket and email them a link to collect the gift later.'],
      ['How long is a saved spot kept?', 'You decide when you create the event: 1 to 30 days after the end. You also decide if guests can use it during the event or only after it.'],
      ['Can I end an event early?', 'Yes, with “End event”. New claims stop. Saved spots keep their own times, so their money stays held. You can take back the rest.'],
    ],
    action: 'Plan an event',
    destination: '/studio/projects',
    tip: 'The page of your event has a poster with the name, the dates and the amount. It shows no ticket.',
  };

  const again: GuideTopic = {
    id: 'again',
    label: 'Run it again',
    title: 'Use an earlier project again',
    steps: [
      ['Open the earlier project', 'You find it in Projects. Its funding or its event must be set up already.'],
      ['Choose “Run it again”', 'Give the new project a name. Then choose “Create draft”.'],
      ['Finish the draft', 'Add recipients or set new dates, and pay for it. Nothing is sent or paid before that.'],
    ],
    questions: [
      ['What is copied?', 'The design, and the amount and number of gifts as a suggestion. The message is copied only if it went to several people and holds nothing private.'],
      ['What is not copied?', 'Recipients, dates, tickets, links, payments and history.'],
      ['Does the earlier project change?', 'No. It stays as it is.'],
      ['Do I pay again?', 'Yes. The new project needs its own payment.'],
      ['Can I drop the suggestions?', 'Yes. Choose “Start from a blank draft instead”.'],
    ],
    action: 'Choose a project',
    destination: '/studio/projects',
    tip: 'This saves time for gifts you give every month, or an event you hold every year.',
  };

  const contacts: GuideTopic = {
    id: 'contacts',
    label: 'Contacts',
    title: 'Keep the people you send to',
    steps: [
      ['Add a person', 'Enter a name, and an email, a wallet address or both.'],
      ['Or bring a list', 'Paste a list to add up to 1,000 people at a time.'],
      ['Use them in a project', 'When you add recipients to a project, choose “From contacts” and select the people you want.'],
    ],
    questions: [
      [
        'Can I send a gift to a contact?',
        boundGifts
          ? 'Yes. Choose “Send a gift” beside the person. The gift form opens with the email or the wallet address filled in. Check it before you send.'
          : 'Yes. Choose “Send a gift” beside a person with an email. The gift form opens with the email filled in.',
      ],
      ['Who can see my contacts?', 'Your contacts belong to your wallet. Other people who use NovaGift do not see them.'],
      ['What are tags for?', 'To find people quickly. Choose a tag to see only the people who have it.'],
      ['Do I need an email for everyone?', 'Only to send a gift by email.' + (boundGifts ? ' A person with a wallet address can also get a gift to that wallet.' : '')],
      ...only(verifiedNames, ['Can I add someone by their username?', 'Yes. Choose “Add by name” and type the exact username. It works only if they turned on the lookup in their Settings.']),
    ],
    action: 'Open Contacts',
    destination: '/contacts',
    tip: 'Ask people before you save their details.',
  };

  const studio: GuideTopic = {
    id: 'studio',
    label: 'Gift Studio',
    title: 'Choose how your gift looks',
    steps: [
      ['Pick a design', 'First choose a kind: ' + list(Object.values(familyNames)) + '. “Original designs” has more. Then choose a design to see it up close.'],
      ['Watch it open', 'Choose “Preview recipient experience” to see what your recipient will see. Nothing is sent.'],
      ['Use it', 'Choose “Use for this gift”. The gift form opens with your design.'],
    ],
    questions: [
      ['Do I need a wallet to look around?', 'No. You can look at every design and preview it, also a locked one.'],
      ['Why is a design locked?', 'You unlock it with Aura Points. Connect your wallet to see how many it needs.'],
      ['Can I always start with the same design?', 'Yes. Open “Customize” and choose “Set as default”. New gifts and new projects in this browser start with that design.'],
      ...only(studio3D, ['Can I add confetti?', 'Yes. Open “Customize”, and under “Celebration” choose “Confetti”. Someone whose device asks for less motion does not see it.']),
      ['Does a new design change gifts I already sent?', 'No. Each gift keeps the design it was sent with.'],
    ],
    action: 'Open Gift Studio',
    destination: '/skins',
    tip: 'Press the heart on an unlocked design to find it again under “Favourites”.',
  };

  const aura: GuideTopic = {
    id: 'aura',
    label: 'Aura Points',
    title: 'Unlock more designs',
    steps: [
      ['Send gifts', 'You earn ' + (pointsPerGift ? pointsPerGift + ' ' : '') + 'Aura Points for each gift that reaches someone else. The amount of the gift does not matter.'],
      ['See your points', 'Sign in with your wallet, then open the clover at the top of the page.'],
      ['Unlock a design', 'Each locked design in Gift Studio needs a number of points. Once you have them, you can use the design.'],
    ],
    questions: [
      [
        'Which gifts count?',
        'All of them: gifts by email, ' +
          (boundGifts ? 'gifts to a wallet, ' : '') +
          'gifts in a project and gifts at an event. A gift to your own wallet does not count. Money you take back does not count.',
      ],
      ['When do I get my points?', 'When your recipient has collected the gift and Stellar has confirmed the payment, not when you send it. New points usually appear within a minute while this page is open.'],
      ['Do I spend points?', 'No. A design that you unlock costs you no points.'],
      ['Do points expire?', 'No. They stay with the wallet that sent the gifts.'],
      ['Can I sell or give away points?', 'No. Points are not money. They only unlock designs.'],
      ['Why is my design still locked?', 'Check that you are signed in with the wallet that sent the gifts.'],
    ],
    action: 'See the designs',
    destination: '/skins',
    tip: 'Each kind of gift has designs that are free from the start.',
  };

  return [start, send, ...(boundGifts ? [wallet] : []), open, thanks, refund, projects, events, again, contacts, studio, aura];
}

const FILLER = ['a', 'an', 'the', 'i', 'my', 'how', 'can', 'do', 'is', 'what', 'to'];

/** The steps and questions in which every word of the query begins a word, in the order of the topics. */
export function searchGuide(topics: GuideTopic[], query: string) {
  const wanted = (query.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => !FILLER.includes(word));
  if (!wanted.length) return [];
  return topics.flatMap((topic) =>
    [...topic.steps, ...topic.questions].flatMap(([title, body]) => {
      const tokens = [topic.label, title, body].join(' ').toLowerCase().split(/[^a-z0-9]+/);
      return wanted.every((word) => tokens.some((token) => token.startsWith(word))) ? [{ topic, title, body }] : [];
    })
  );
}
