import { describe, it, expect } from 'vitest';
import { makeProjectResponse } from '@/test/apiMocks';
import type { ProjectDetail } from '@/api/projects.api';
import type { SavedSpot } from '@/api/funding.api';
import { mergeProject, mergeSpots, shareableProject, shareableSpots } from './shareableMoney';

/** A project as the page holds it (the parts the merge reads). */
function project(): ProjectDetail {
  const { project: p } = makeProjectResponse({ status: 'ACTIVE' });
  return {
    id: p.id, name: p.name, kind: 'QR_EVENT', recipientsCount: 2, assetCode: 'XLM', budget: 6, schedule: { issueAt: '2026-12-19' }, status: 'ACTIVE',
    stats: { opened: 1, pending: 0, expired: 0 }, recipients: [], funding: null, ownerWallet: p.ownerWallet,
    qrEvent: { ...p.qrEvent, amount: '3', codes: p.qrEvent.codes.map((c) => ({ ...c, status: c.status as 'USED' | 'ACTIVE', assignedContact: c.id === 'code_2' ? 'invitee@example.test' : null })) },
  } as ProjectDetail;
}
const spot: SavedSpot = { id: 'pass_1', email: 'saver@example.test', status: 'ISSUED', reservedAmount: '3', issuedAt: '2026-12-19T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z', redeemedAt: null, walletAddress: null };

describe('what windows share about a project and its saved spots (round 6, R1b, F5)', () => {
  it('leaves out ticket codes, invitation addresses and guest emails, and the receiving window fills them in', () => {
    const shared = shareableProject(project());
    expect(JSON.stringify(shared)).not.toMatch(/TICKET|invitee@|saver@/);
    const mine = project();
    const theirs = { ...shared, qrEvent: { ...shared.qrEvent!, codes: shared.qrEvent!.codes.map((c) => ({ ...c, status: 'USED' as const })) } };
    const merged = mergeProject(theirs, mine)!;
    expect(merged.qrEvent!.codes.map((c) => [c.code, c.status, c.assignedContact])).toEqual([
      ['TICKET1', 'USED', null],
      ['TICKET2', 'USED', 'invitee@example.test'],
    ]);
    expect(JSON.stringify(shareableSpots([spot]))).not.toContain('saver@');
    expect(mergeSpots(shareableSpots([{ ...spot, status: 'REDEEMED' }]), [spot])).toEqual([{ ...spot, status: 'REDEEMED' }]);
  });

  it('a ticket, an invitation or a saved spot the receiving window has never seen makes it read for itself', () => {
    const mine = project();
    const withNewTicket = shareableProject({ ...mine, qrEvent: { ...mine.qrEvent!, codes: [...mine.qrEvent!.codes, { id: 'code_3', code: 'TICKET3', status: 'ACTIVE' }] } });
    expect(mergeProject(withNewTicket, mine)).toBeNull();
    const notInvitedHere = { ...mine, qrEvent: { ...mine.qrEvent!, codes: mine.qrEvent!.codes.map((c) => ({ ...c, assignedContact: null })) } };
    expect(mergeProject(shareableProject(mine), notInvitedHere)).toBeNull();
    expect(mergeProject(shareableProject(mine), undefined)).toBeNull();
    expect(mergeSpots(shareableSpots([spot]), [])).toBeNull();
  });
});
