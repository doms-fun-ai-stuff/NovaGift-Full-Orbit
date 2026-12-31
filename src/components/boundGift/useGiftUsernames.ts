import { useQuery } from '@tanstack/react-query';
import { requestJson } from '@/api/http';
import type { ProjectDetail } from '@/api/projects.api';
import { isBoundTo } from '@/lib/boundGift';
import { useIdentityGeneration } from '@/lib/identitySession';

type StoredRecipient = {
  id: string;
  wallet: string | null;
  metadata?: { bound?: { network?: string; username?: string } } | null;
};

/** The project summary keeps only the network. Read the sender's saved
 * confirmation even after rollback, without looking up a public name again. */
export function useGiftUsernames(project: ProjectDetail) {
  const generation = useIdentityGeneration();
  const bound = project.recipients.filter(isBoundTo);
  const query = useQuery({
    queryKey: ['gift-usernames', generation, project.id, bound.map(r => [r.id, r.wallet, r.boundNetwork, r.status])],
    enabled: bound.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const { recipients } = await requestJson<{ recipients: StoredRecipient[] }>(
        `/api/recipients/${encodeURIComponent(project.id)}`, { auth: true, signal },
      );
      const rows = new Map(recipients.map(row => [row.id, row]));
      const names = new Map<string, string>();
      for (const recipient of bound) {
        const row = rows.get(recipient.id);
        const binding = row?.metadata?.bound;
        if (!row || row.wallet !== recipient.wallet || !binding || binding.network !== recipient.boundNetwork) {
          throw new Error('The stored wallet binding could not be read.');
        }
        if (binding.username) names.set(recipient.id, binding.username);
      }
      return names;
    },
  });
  return {
    names: query.data ?? new Map<string, string>(),
    loading: bound.length > 0 && (query.isPending || query.isFetching),
    failed: query.isError,
    retry: query.refetch,
  };
}
