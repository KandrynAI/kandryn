// All valid action strings — add new ones here as features are added
export const AUDIT_ACTIONS = [
  // Auth
  'user.signed_in',
  'user.signed_out',

  // Team management
  'team.created',
  'team.updated',
  'member.invited',
  'member.joined',
  'member.removed',
  'member.role_changed',
  'invite.canceled',
  'invite.resent',
  'invite.link_copied',

  // Credentials
  'credential.set',
  'credential.deleted',
  'team_credential.set',
  'team_credential.deleted',
  // An admin's own connection copied into the workspace (TA-3). Key names only.
  'team_credential.moved',
  // Whose model credentials this user's runs spend. Unlike a credential,
  // the value is safe to record on both sides of the change.
  'agent_key_source.changed',
  // The two workspace settings an admin owns (0046). Both values are safe to
  // record on each side: neither is a credential.
  'workspace_agent_source.changed',
  // A workspace's edition (ED-1), changed by Kandryn's operator with
  // scripts/set-edition, never from the app. Both editions are safe to record.
  'workspace.edition_changed',
  // M-0: a registered named reader opened never-read files (name and count only).
  'never_read.reader_used',
  'workspace_personal_credentials.changed',

  // Projects
  'project.created',
  'project.updated',
  'project.deleted',
  'project.moved_to_workspace',
  'project.synced',
  'repository.connected',
  'repository.deleted',
  // The whole-repository code review (0051). Started by hand and collected by
  // the dispatcher, so the completion is attributed to whoever started it.
  'review.scan_started',
  'review.scan_completed',
  'review.finding_acknowledged',
  // A re-index of the whole repository, started by hand (0047). Recorded
  // because the action moved from owner-only to canAdminister: a team admin can
  // now re-index a repository they do not own, so the row's user_id no longer
  // answers who asked for it.
  'repository.reindex_started',
  // The VistA packages and prefixes a project's team owns (M-2c), set by a
  // workspace admin. Metadata holds the lists before and after.
  'project.vista_owned_changed',
  'project.vista_release_changed',
  'domain.extraction_started',

  // Run pipeline
  'run.triggered',
  'run.scheduled',
  'run.canceled',
  'run.failed',
  'run.committed',
  // A suggestion committed past a failed coherence gate via explicit override.
  'run.override_committed',
  // Confidence gate (Phase 4)
  'run.plan_approved',
  'run.plan_rejected',
  // Previews requested on a run (TA-5): who asked, now that any member can.
  'run.mockup_requested',
  'run.behavior_table_requested',
  // A scheduled run held at dispatch (item busy, starter left), and a decided
  // run nobody started, released so its item is free again.
  'run.held',
  'run.released',

  // Baseline security scan (0035) — an existing codebase, no gate, no commit.
  'baseline.scan_started',
  'baseline.scan_completed',
  'baseline.finding_acknowledged',
  'baseline.findings_pushed',

  // Change plan (Phase 2)
  'plan.generated',
  'plan.edited',
  'plan.file_removed',
  'plan.file_added',
  'plan.regenerated',
  'plan.failed',
  // M (M-3c): the planner found no routine change right for the request.
  'plan.declined',

  // Post-commit agents
  'veria.review_run',
  'aegis.scan_run',
  'aegis.finding_pushed',
  'aegis.remediation_started',
  // A blocked Aegis security gate cleared by an admin with a mandatory reason.
  'aegis.gate_overridden',
  'narratia.runbook_generated',
  'narratia.runbook_pushed',

  // Sequence Guard (0038) — run-order checks and the override decision trail.
  'sequence.flagged',
  'sequence.override_confirmed',
  'sequence.heeded',
  'sequence.canceled',
  'sequence.run_held',
  'sequence.override_outcome',
  'sequence.policy_changed',

  // Project knowledge (0041) — metadata only; document text is never logged.
  'knowledge.source_added',
  'knowledge.source_updated',
  'knowledge.source_replaced',
  'knowledge.source_deleted',

  // UI style profile (0042) — deterministic extraction, metadata only.
  'ui_style.extracted',
  'ui_style.updated',

  // Jira app (Forge, 0043) — identifiers only; never a code, token or issue text.
  'jira.installation_registered',
  'jira.account_linked',
  'jira.account_unlinked',

  // Outbound actions that spend a project's connection (TA-3): who asked.
  // Recorded where nothing else names the person who acted. Run actions are
  // owner-only until TA-5, so the run row already names them.
  // A work item created or edited in Kandryn, naming who did it (TA-4).
  'work_item.created',
  'work_item.updated',
  'work_item.pushed_to_plm',
  'work_item.closed_in_plm',
  'work_item.broken_down',

  // Tests
  'tests.generated',
  'tests.committed',
  'tests.pushed_to_plm',
] as const;

export type AuditAction = typeof AUDIT_ACTIONS[number];

export interface AuditLogEntry {
  id: number;
  teamId: number | null;
  userId: string;
  action: AuditAction;
  entityType: string | null;
  entityId: number | null;
  metadata: Record<string, unknown> | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
}

// What the API returns (with display-friendly fields)
export interface AuditLogRow extends AuditLogEntry {
  userEmail?: string; // populated from Clerk if available
  actionLabel: string; // human-readable: "Run committed"
  entityLabel?: string; // e.g. "PAY-214 · Idempotency keys"
}

// Plan-based retention in days
export const AUDIT_RETENTION_DAYS: Record<string, number> = {
  free: 30,
  pro: 90,
  max: 90,
  enterprise: 365,
};
