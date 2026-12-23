export type Chip = { label: string; bg: string; color: string };

// What to show next to a stage assignee. The raw acceptance flag only matters for a work stage that hasn't
// finished: finished stages are just "Done", and reviewers never accept, they review.
export function assigneeChip(o: {
  acceptance?: string | null; working?: boolean; logged?: boolean;
  stageDone: boolean; stageCurrent: boolean; reviewStage: boolean; again?: boolean;   // again: reviewing changes after a send-back
}): Chip | null {
  if (o.acceptance === 'declined') return { label: 'Declined', bg: 'rgba(198,40,40,0.12)', color: '#c62828' };
  if (o.stageDone) return { label: 'Done', bg: 'rgba(31,122,77,0.12)', color: '#1f7a4d' };
  // "Reviewing"/"Working" only while their timer is actually running
  if (o.reviewStage) {
    if (!o.stageCurrent) return null;
    return o.working ? { label: o.again ? 'Re-reviewing' : 'Reviewing', bg: 'rgba(0,0,0,0.12)', color: '#000' } : { label: o.again ? 'Changes in · re-review not started' : 'Review not started', bg: 'rgba(255,221,0,0.12)', color: '#000' };
  }
  if (o.working) return { label: 'Working', bg: 'rgba(0,0,0,0.12)', color: '#000' };
  if (o.acceptance === 'accepted' && o.stageCurrent) return o.logged
    ? { label: 'Paused', bg: 'rgba(255,221,0,0.12)', color: '#000' }
    : { label: 'Accepted · not started', bg: 'rgba(0,0,0,0.15)', color: '#5a5a5a' };
  if (o.acceptance === 'accepted') return { label: 'Accepted', bg: 'rgba(31,122,77,0.12)', color: '#1f7a4d' };
  return { label: 'Awaiting acceptance', bg: 'rgba(0,0,0,0.15)', color: '#5a5a5a' };
}
