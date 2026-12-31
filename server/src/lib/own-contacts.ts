import type { Prisma } from '@prisma/client';

/** A ticket is set aside for a contact, whose wallet decides who may claim. One refusal for a foreign id and for a missing one. */
export const CONTACT_NOT_OWN = {
  error: 'contact_not_in_list',
  message: 'One of these contacts is not in the contact list of this project’s host. Load the contacts again and choose from them.',
};

/** Those of these ids that are contacts of this project's owner, whoever asks: an administrator acts for the host. */
export async function contactsOf(
  db: Pick<Prisma.TransactionClient, 'contact'>, ownerWallet: string | null, ids: Array<string | undefined>
): Promise<Set<string | undefined>> {
  const wanted = ids.filter((id): id is string => !!id);
  if (!wanted.length) return new Set();
  const found = await db.contact.findMany({ where: { id: { in: wanted }, ownerWallet }, select: { id: true } });
  return new Set(found.map(({ id }) => id));
}
