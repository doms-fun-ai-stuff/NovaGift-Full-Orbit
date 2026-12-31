/** The door's sheet: the keyboard stays inside it and goes back to where it came from. */
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { DoorUnresolved } from './DoorResult';

const onCheck = vi.fn();
afterEach(() => {
  cleanup();
  onCheck.mockClear();
});

async function openHandoff() {
  render(
    <DoorUnresolved attemptId="11111111-2222-4333-8444-555555555555" savedAt={Date.parse('2026-12-29T01:05:00.000Z')} recovering={false} ended={false} timeZone="America/Toronto" onCheck={onCheck} onHanded={vi.fn()} />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByTestId('door-handoff'));
  return { user, sheet: screen.getByTestId('door-handoff-sheet') };
}

it('keeps the Tab key inside the sheet, in both directions', async () => {
  const { user, sheet } = await openHandoff();
  expect(screen.getByRole('heading', { name: 'Hand to the lead' })).toHaveFocus();
  const told = within(sheet).getByRole('button', { name: 'I’ve told the lead' });
  const keep = within(sheet).getByRole('button', { name: 'Keep checking' });
  await user.tab({ shift: true });
  expect(keep).toHaveFocus();
  for (const next of [told, keep, told]) {
    await user.tab();
    expect(next).toHaveFocus();
  }
  for (const next of [keep, told, keep]) {
    await user.tab({ shift: true });
    expect(next).toHaveFocus();
  }
  await user.keyboard('{Enter}');
  expect(onCheck).not.toHaveBeenCalled();
});

it.each(['{Escape}', 'the button'])('gives the keyboard back to the control that opened it, left by %s', async (way) => {
  const { user } = await openHandoff();
  if (way === 'the button') await user.click(screen.getByRole('button', { name: 'Keep checking' }));
  else await user.keyboard(way);
  expect(screen.queryByTestId('door-handoff-sheet')).toBeNull();
  expect(screen.getByTestId('door-handoff')).toHaveFocus();
});
