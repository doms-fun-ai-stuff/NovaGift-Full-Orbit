import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { StartsFrom } from '@/api/runAgain.api';
import { label } from '@/components/gift/editions';
import { RunAgainNotice } from './RunAgainNotice';

const LOOK = { version: 1, assetVersion: 1, skin: 'coral', reveal: 'unfold', celebration: 'starlight' } as const;
const start = (over: Partial<StartsFrom> = {}): StartsFrom => ({
  presentation: LOOK, note: null, senderName: null, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: null, ...over,
});
const show = (carried: StartsFrom, kind: 'STANDARD' | 'QR_EVENT' = 'STANDARD', onDiscard = vi.fn().mockResolvedValue(undefined)) =>
  render(<RunAgainNotice carried={carried} kind={kind} assetCode="XLM" onDiscard={onDiscard} />);

describe('the notice on a draft made by Run it again', () => {
  it('a QR draft: the design by name, the suggested gifts, what was left behind and what comes next', () => {
    show(start(), 'QR_EVENT');
    const notice = screen.getByTestId('run-again-notice');
    expect(screen.getByTestId('run-again-design')).toHaveTextContent('Design: Coral');
    expect(screen.getByTestId('run-again-suggestion')).toHaveTextContent('Suggested: 3 gifts of 3 XLM each (9 XLM in all)');
    expect(screen.queryByTestId('run-again-message')).not.toBeInTheDocument();
    expect(screen.queryByTestId('run-again-left-behind')).not.toBeInTheDocument();
    expect(notice).toHaveTextContent('Nothing has been sent or paid');
    expect(notice).toHaveTextContent('set a new schedule, make new tickets and fund it');
    expect(notice).toHaveTextContent('Not copied: recipients and contacts, dates, tickets and links, deposits, payouts and history');
  });

  it('names a design of the collection as the gift page does, and a ribbon initial that every gift would carry', () => {
    const vinyl = { version: 1, assetVersion: 4, wrap: 'present', skin: 'silver', reveal: 'unfold', celebration: 'confetti', initial: 'J' } as const;
    const { unmount } = show(start({ presentation: vinyl }));
    expect(screen.getByTestId('run-again-design')).toHaveTextContent(`Design: ${label(vinyl).name}, with the initial J on every gift's ribbon`);
    unmount();
    show(start({ presentation: { ...vinyl, initial: undefined } }));
    expect(screen.getByTestId('run-again-design')).toHaveTextContent(new RegExp(`Design: ${label(vinyl).name}$`));
  });

  it('a Standard draft: the message and its signature in full, and where each suggestion is used', () => {
    show(start({ note: 'Thank you for helping at launch night.', senderName: 'The volunteers desk', suggestedAmount: '2.5', suggestedCount: 2 }));
    expect(screen.getByTestId('run-again-message')).toHaveTextContent('Message: “Thank you for helping at launch night.” signed “The volunteers desk”');
    expect(screen.getByTestId('run-again-suggestion')).toHaveTextContent('Suggested: 2 gifts of 2.5 XLM each (5 XLM in all)');
    const notice = screen.getByTestId('run-again-notice');
    expect(notice).toHaveTextContent('add recipients, prepare funding and fund it');
    expect(notice).toHaveTextContent('The design and the message are applied when you prepare funding');
  });

  it('says plainly when there is no design, no message or no single amount to suggest', () => {
    show(start({ presentation: null, suggestedAmount: null }));
    expect(screen.getByTestId('run-again-design')).toHaveTextContent('Design: the standard one (the earlier project had none of its own)');
    expect(screen.getByTestId('run-again-suggestion')).toHaveTextContent('Suggested: 3 gifts (the earlier gifts were not all the same amount, so none is suggested)');
    expect(screen.queryByTestId('run-again-message')).not.toBeInTheDocument();
  });

  it.each([
    ['names_recipient', 'The earlier message or its signature was not copied, because it names one of the earlier recipients.'],
    ['private_detail', 'The earlier message or its signature was not copied, because it holds a number, an address, a link or a payment reference.'],
    ['not_to_several', 'The earlier message was not copied: it was not sent to several people, so it may have been written for one.'],
  ] as const)('says in one sentence why a message was left behind (%s)', (reason, sentence) => {
    show(start({ wordsLeftBehind: reason }));
    expect(screen.getByTestId('run-again-left-behind')).toHaveTextContent(sentence);
  });

  it('a signature without a message, and a message without a signature, are each shown as they are', () => {
    const { unmount } = show(start({ senderName: 'The volunteers desk', wordsLeftBehind: 'names_recipient' }));
    expect(screen.getByTestId('run-again-message')).toHaveTextContent('Signed “The volunteers desk”');
    expect(screen.getByTestId('run-again-left-behind')).toBeInTheDocument();
    unmount();
    show(start({ note: 'Thank you.' }));
    expect(screen.getByTestId('run-again-message')).toHaveTextContent('Message: “Thank you.”');
    expect(screen.getByTestId('run-again-message')).not.toHaveTextContent('signed');
  });

  it('lets the host start from a blank draft instead, once, and says so when it could not be done', async () => {
    const onDiscard = vi.fn().mockRejectedValueOnce(new Error('This project is no longer a draft, so the record of what it started from is kept.')).mockResolvedValue(undefined);
    show(start(), 'STANDARD', onDiscard);
    await userEvent.click(screen.getByTestId('run-again-discard'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The suggestions were not removed. This project is no longer a draft');
    await userEvent.click(screen.getByTestId('run-again-discard'));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(onDiscard).toHaveBeenCalledTimes(2);
  });

  describe('the host decides about the words (review S2)', () => {
    const words = { note: 'Thank you for helping at launch night.', senderName: 'The volunteers desk' };
    const showStandard = (carried: StartsFrom, onSaveWords = vi.fn().mockResolvedValue(undefined)) => {
      render(<RunAgainNotice carried={carried} kind="STANDARD" assetCode="XLM" onDiscard={vi.fn().mockResolvedValue(undefined)} onSaveWords={onSaveWords} />);
      return onSaveWords;
    };

    it('Edit the message opens the message and the signature as they are; Save stores what was typed, once, and closes', async () => {
      const onSaveWords = showStandard(start(words));
      const user = userEvent.setup();
      expect(screen.queryByTestId('run-again-note')).not.toBeInTheDocument();
      await user.click(screen.getByTestId('run-again-edit-words'));
      expect(screen.getByTestId('run-again-note')).toHaveValue(words.note);
      expect(screen.getByTestId('run-again-sender')).toHaveValue(words.senderName);
      await user.clear(screen.getByTestId('run-again-note'));
      await user.type(screen.getByTestId('run-again-note'), 'Thank you all, see you in spring.');
      await user.clear(screen.getByTestId('run-again-sender'));
      await user.click(screen.getByTestId('run-again-save-words'));
      await waitFor(() => expect(screen.queryByTestId('run-again-note')).not.toBeInTheDocument());
      expect(onSaveWords.mock.calls).toEqual([[{ note: 'Thank you all, see you in spring.', senderName: null }]]);
    });

    it('a refused edit says why, in the server\'s words, and keeps what was typed; Cancel puts the stored words back', async () => {
      const onSaveWords = showStandard(start(words), vi.fn().mockRejectedValue(new Error('A message for everyone cannot name one of the recipients on this draft. Change it, or leave it out.')));
      const user = userEvent.setup();
      await user.click(screen.getByTestId('run-again-edit-words'));
      await user.clear(screen.getByTestId('run-again-note'));
      await user.type(screen.getByTestId('run-again-note'), 'Thank you Noor.');
      await user.click(screen.getByTestId('run-again-save-words'));
      expect(await screen.findByRole('alert')).toHaveTextContent('The message was not saved. A message for everyone cannot name one of the recipients on this draft.');
      expect(screen.getByTestId('run-again-note')).toHaveValue('Thank you Noor.');
      await user.click(screen.getByTestId('run-again-cancel-words'));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await user.click(screen.getByTestId('run-again-edit-words'));
      expect(screen.getByTestId('run-again-note')).toHaveValue(words.note);
      expect(onSaveWords).toHaveBeenCalledTimes(1);
    });

    it('Leave the message out drops the message and the signature alone', async () => {
      const onSaveWords = showStandard(start(words));
      await userEvent.click(screen.getByTestId('run-again-drop-words'));
      expect(onSaveWords.mock.calls).toEqual([[{ note: null, senderName: null }]]);
      expect(screen.getByTestId('run-again-discard')).toBeInTheDocument();
    });

    it('with no message carried, the host can write one, and there is nothing to leave out', async () => {
      showStandard(start({ wordsLeftBehind: 'names_recipient' }));
      expect(screen.getByTestId('run-again-edit-words')).toHaveTextContent('Write a message');
      expect(screen.queryByTestId('run-again-drop-words')).not.toBeInTheDocument();
      await userEvent.click(screen.getByTestId('run-again-edit-words'));
      expect(screen.getByTestId('run-again-note')).toHaveValue('');
      expect(screen.getByTestId('run-again-notice')).toHaveTextContent('Plain words only: no numbers, addresses or links, and nobody\'s name');
    });

    it('a QR draft has no message to edit: an event sends none', () => {
      show(start(), 'QR_EVENT');
      expect(screen.queryByTestId('run-again-edit-words')).not.toBeInTheDocument();
      expect(screen.queryByTestId('run-again-drop-words')).not.toBeInTheDocument();
    });
  });
});
