// What a change does to the lists of projects that are loaded, or being loaded.
import { act, cleanup, render, screen, waitFor } from '@/test-utils';
import { QueryClient, useQuery } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { giftsChanged, projectDeleted } from './projectLists';

const LIST = ['studio', 'projects', 'list', 'page'];
const row = (id: string) => ({ id, name: 'Project ' + id });
/** A list whose answers are given one by one, in any order. */
function reader() {
  const answers: Array<(rows: Array<{ id: string }>) => void> = [];
  const read = vi.fn(() => new Promise<Array<{ id: string; name: string }>>((done) => void answers.push(done as never)));
  const List = () => <p data-testid="list">{useQuery({ queryKey: LIST, queryFn: read }).data?.map(({ name }) => name).join() ?? 'loading'}</p>;
  return { answers, read, List };
}
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const listed = () => screen.getByTestId('list');

afterEach(cleanup);

it('a first answer that began before a gift was sent does not stand for the list after it', async () => {
  const { answers, read, List } = reader();
  const queryClient = client();
  render(<List />, { queryClient });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  act(() => giftsChanged(queryClient));
  await waitFor(() => expect(read, 'it is read again, although nothing had arrived yet').toHaveBeenCalledTimes(2));
  await act(async () => answers[0]([]));
  expect(listed()).toHaveTextContent('loading');
  await act(async () => answers[1]([row('sent')]));
  await waitFor(() => expect(listed()).toHaveTextContent('Project sent'));
});

it('nor does it bring back a project that was removed meanwhile', async () => {
  const { answers, read, List } = reader();
  const queryClient = client();
  render(<List />, { queryClient });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  act(() => projectDeleted(queryClient, 'gone'));
  await act(async () => answers[0]([row('gone'), row('kept')]));
  expect(listed()).not.toHaveTextContent('Project gone');
  await act(async () => answers[1]([row('kept')]));
  await waitFor(() => expect(listed()).toHaveTextContent(/^Project kept$/));
});

it('a removed project leaves the list at once, and the others keep the time at which they were read', async () => {
  const { answers, List } = reader();
  const queryClient = client();
  const readAt = Date.now() - 20_000;
  queryClient.setQueryData(LIST, [row('gone'), row('kept')], { updatedAt: readAt });
  render(<List />, { queryClient });
  act(() => projectDeleted(queryClient, 'gone'));
  await waitFor(() => expect(listed()).toHaveTextContent(/^Project kept$/));
  expect(queryClient.getQueryState(LIST)?.dataUpdatedAt).toBe(readAt);
  await act(async () => answers.at(-1)!([row('kept')]));
  await waitFor(() => expect(queryClient.getQueryState(LIST)!.dataUpdatedAt).toBeGreaterThan(readAt));
});
