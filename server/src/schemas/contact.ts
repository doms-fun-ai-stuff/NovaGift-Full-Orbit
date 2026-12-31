import { z } from "zod";
import { StrKey } from "@stellar/stellar-sdk";

const isStellarAccount = (value: string) => StrKey.isValidEd25519PublicKey(value);

export const ContactUpsert = z.object({
  displayName: z.string().trim().min(1).max(80),
  // Lower-cased so one owner cannot hold the same address twice under different casing.
  email: z.string().trim().toLowerCase().email().optional().or(z.literal("").transform(() => undefined)),
  wallet: z.string().trim().optional().refine((v) => !v || isStellarAccount(v), "invalid Stellar public key").transform((v) => v === "" ? null : v),
  tags: z.array(z.string().trim().min(1)).default([]),
});
export type ContactUpsert = z.infer<typeof ContactUpsert>;

// The Studio recipient picker loads a host's whole address book in one request.
export const MAX_CONTACTS_PAGE_SIZE = 1000;

export const ContactQuery = z.object({
  q: z.string().trim().default(""),
  tag: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_CONTACTS_PAGE_SIZE).default(20),
});

/** ?id=a,b or ?id=a&id=b */
export const ContactIds = z.preprocess(
  (value) => (Array.isArray(value) ? value : String(value ?? "").split(",").filter(Boolean)),
  z.array(z.string().cuid()).min(1).max(MAX_CONTACTS_PAGE_SIZE)
);
