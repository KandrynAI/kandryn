/**
 * What the workspace connections list says about each connection (TA-3), with
 * no markup, so it can be tested (a .tsx cannot be).
 *
 * The list is for admins. It answers one question per connection: does this
 * workspace have it, and does anything need it yet. Nothing here ever holds a
 * credential value; the server sends yes, no and counts.
 */
import type { WorkspaceConnection } from '@/services/api';

export type ConnectionTone = 'ok' | 'missing' | 'quiet';

export interface ConnectionView {
  status: string;
  tone: ConnectionTone;
  detail: string;
  /** Offer "Move to workspace": the admin holds a complete copy under My account. */
  offerMove: boolean;
}

function projects(n: number): string {
  return n === 1 ? '1 project' : `${n} projects`;
}

export function connectionView(c: WorkspaceConnection): ConnectionView {
  if (c.present) {
    return {
      status: c.providedByKandryn ? 'Provided by Kandryn' : 'Connected',
      tone: 'ok',
      detail: c.neededBy == null ? 'Used when someone sends a runbook there.' : c.neededBy > 0 ? `Used by ${projects(c.neededBy)}.` : 'No project uses it yet.',
      offerMove: false,
    };
  }
  if (c.neededBy != null && c.neededBy > 0) {
    return {
      status: 'Missing',
      tone: 'missing',
      detail: `Needed by ${projects(c.neededBy)}. Work on them is refused until it is connected.`,
      offerMove: c.canMoveOwn,
    };
  }
  return {
    status: 'Not connected',
    tone: 'quiet',
    detail: c.neededBy == null ? 'Optional. Needed only to send runbooks there.' : 'Not needed by any project yet.',
    offerMove: c.canMoveOwn,
  };
}

/** How many connections are missing that a project needs: the count the heading shows. */
export function missingCount(list: WorkspaceConnection[]): number {
  return list.filter((c) => connectionView(c).tone === 'missing').length;
}

/** The confirmation sentence before a move, naming the connection and what happens to the personal copy. */
export function moveConfirmText(c: WorkspaceConnection): string {
  return `Copy your own ${c.label} from My account into this workspace? Every project in the workspace will use it. Your own copy stays where it is.`;
}
