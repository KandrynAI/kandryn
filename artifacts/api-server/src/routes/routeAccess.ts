/**
 * Every route, classified by who may reach it (TA-1).
 *
 * `routeAccess.guard.test.ts` fails the build when a route in `routes/` is
 * missing from this table (or listed here but gone), when a `public` or
 * `internal` route is mounted after `requireAuth` or any other route before
 * it, and when a `project-read` route does not call the shared check
 * (`services/access.ts`). A new route therefore has to be placed in a class,
 * and a new project read cannot skip the check.
 *
 * Classes:
 * - public:        no sign-in, mounted before requireAuth. Shows nothing tenant-scoped.
 * - internal:      the cron and service callbacks, behind a shared secret.
 * - own:           the caller's own account or workspace, not a project
 *                  (credentials, invites, legacy tasks, their own run history).
 * - project-read:  reads a project or something inside it, behind the shared check.
 * - project-work:  a project's daily delivery work (TA-4): sync, and create,
 *                  edit, close, break down and push work items. Every member
 *                  of a shared project's workspace, or the creator of one that
 *                  is not shared. Since TA-5 also the delivery work on a run:
 *                  start, execute, approve or edit a plan, regenerate, commit,
 *                  review, scan, tests, runbook, previews, the run-order check.
 *                  Each calls one of WORK_CHECK_CALLS (projectWork.guard.test.ts)
 *                  and reads items and runs by project. Who may approve under
 *                  a second-approver rule, override a gate or the run order,
 *                  or cancel someone else's run is decided inside the route.
 * - project-write: changes a project's data or spends a credential on it. Each
 *                  keeps the check it had before TA-1; later PRs move them.
 * - admin:         a workspace admin's collection (requireAdmin or its equivalent),
 *                  and since TA-3 every route that changes a workspace,
 *                  integration, model, repository or project setting. Each
 *                  calls one of ADMIN_CHECK_CALLS (adminRoutes.guard.test.ts).
 */
export type RouteClass = "public" | "internal" | "own" | "project-read" | "project-work" | "project-write" | "admin";

export const ROUTE_ACCESS: Record<string, RouteClass> = {
  // --- public ---
  "GET /health": "public",
  "GET /healthz": "public",
  "POST /waitlist": "public",
  "POST /contact": "public",
  "POST /invites/preview": "public",
  // The Jira panel: Forge-token gated (forgeAuth), never a Clerk session.
  "POST /ext/jira/v1/link/start": "public",
  "GET /ext/jira/v1/issue": "public",
  "POST /ext/jira/v1/lifecycle/uninstalled": "public",

  // --- internal (CRON_SECRET or the indexing service secret) ---
  "GET /internal/dispatch-runs": "internal",
  "POST /internal/dispatch-runs": "internal",
  "GET /internal/audit-cleanup": "internal",
  "POST /internal/audit-cleanup": "internal",
  "GET /internal/model-settings": "internal",
  "GET /internal/security-data": "internal",
  "GET /internal/encrypt-configs": "internal",
  "POST /internal/encrypt-configs": "internal",
  "POST /internal/graphify-callback": "internal",

  // --- own account ---
  "GET /config": "own",
  "GET /config/agents": "own",
  "PUT /config/agents": "own",
  "PUT /config": "own",
  "PATCH /config": "own",
  "DELETE /config/:key": "own",
  "POST /auth/github-sync": "own",
  "GET /config/test/:integration": "own",
  "POST /config/test/:integration": "own",
  "POST /integrations/jira/link/complete": "own",
  "GET /integrations/jira/links": "own",
  "DELETE /integrations/jira/links/:id": "own",
  "GET /teams/me": "own",
  // The caller's own memberships (TA-8).
  "POST /teams/switch": "own",
  "POST /teams": "own",
  "POST /teams/bootstrap": "own",
  "POST /invites/lookup": "own",
  "GET /invites/pending": "own",
  "POST /invites/accept": "own",
  "GET /teams/:teamId/members": "own",
  "GET /teams/:teamId/settings": "own",
  "GET /teams/:teamId/integrations": "own",
  "GET /team/sequence-policy": "own",
  // Projects are created in the caller's own workspace, by anyone, as before.
  "POST /projects/backfill": "own",
  // The legacy single-task flow is personal.
  "GET /tasks": "own",
  "POST /tasks": "own",
  "GET /tasks/:id": "own",
  "PATCH /tasks/:id": "own",
  "DELETE /tasks/:id": "own",
  "POST /tasks/:taskId/suggestions": "own",
  "POST /tasks/:taskId/commit": "own",
  "POST /tasks/:taskId/complete": "own",

  // --- project reads: the shared check ---
  "GET /projects": "project-read",
  "GET /projects/:id": "project-read",
  "GET /projects/:id/work-items": "project-read",
  "GET /projects/:id/run-order": "project-read",
  "GET /projects/:id/knowledge": "project-read",
  "GET /projects/:id/ui-style": "project-read",
  "GET /runs": "project-read",
  "GET /runs/:id": "project-read",
  "GET /runs/:id/events": "project-read",
  "GET /runs/:id/security/overrides": "project-read",
  "GET /repositories": "project-read",
  "GET /repositories/:id": "project-read",
  "GET /repositories/:repoId/graph": "project-read",
  "GET /repositories/:repoId/baseline": "project-read",
  "GET /baseline-scans/:id": "project-read",
  "GET /repositories/:repoId/review": "project-read",
  "GET /repositories/:repoId/dependencies": "project-read",
  "GET /repositories/:repoId/dependencies/findings": "project-read",
  "GET /repositories/:repoId/code-index": "project-read",
  "GET /projects/:id/vista-settings": "project-read",
  "GET /runs/:id/secrets": "project-read",
  "GET /review-scans/:id": "project-read",
  // Dashboard counts and delivery reports (TA-6): by project, through the
  // shared check, for every member (services/reportScope.ts).
  "GET /stats/dashboard": "project-read",
  "GET /stats/tasks-by-status": "project-read",
  "GET /stats/tasks-by-source": "project-read",
  "GET /stats/recent-activity": "project-read",
  "GET /reports/summary": "project-read",
  "GET /reports/retrieval-attribution": "project-read",
  "GET /reports/plan-acceptance": "project-read",
  "GET /reports/coherence": "project-read",
  "GET /reports/confidence-distribution": "project-read",
  "GET /reports/agent-win": "project-read",
  "GET /reports/throughput": "project-read",
  "GET /reports/time-to-pr": "project-read",
  "GET /reports/security-posture": "project-read",

  // --- project work: every member of the project's workspace (TA-4) ---
  "POST /projects/:id/sync": "project-work",
  "POST /projects/:id/work-items": "project-work",
  "PATCH /work-items/:id": "project-work",
  "POST /work-items/:id/breakdown": "project-work",
  "POST /work-items/:id/push-to-plm": "project-work",
  // Runs for members (TA-5). The file tree reads the repository host, with the
  // project workspace's connection, so it opens to those who may act on the run.
  "GET /runs/:id/tree": "project-work",
  "POST /work-items/:id/runs": "project-work",
  "POST /work-items/:id/sequence-check": "project-work",
  "POST /work-items/:id/sequence-check/:checkId/impact": "project-work",
  "POST /work-items/:id/sequence-check/:checkId/event": "project-work",
  "POST /work-items/:id/tests/generate": "project-work",
  "POST /work-items/:id/tests/commit-script": "project-work",
  "POST /work-items/:id/tests/push": "project-work",
  "POST /runs/:id/execute": "project-work",
  "POST /runs/:id/plan/revise": "project-work",
  "POST /runs/:id/plan/regenerate": "project-work",
  "POST /runs/:id/plan/approve": "project-work",
  "POST /runs/:id/plan/reject": "project-work",
  "POST /runs/:id/cancel": "project-work",
  "POST /runs/:id/commit": "project-work",
  "POST /runs/:runId/suggestions/:suggestionId/screen-mockup": "project-work",
  "POST /runs/:runId/suggestions/:suggestionId/behavior-table": "project-work",
  "POST /runs/:id/review": "project-work",
  "POST /runs/:id/remediation-draft": "project-work",
  "POST /runs/:id/security": "project-work",
  "POST /runs/:id/runbook": "project-work",
  "POST /runs/:id/security/remediate": "project-work",

  // --- project writes: unchanged checks ---
  // Two GETs are here, not under project-read, because each calls a
  // repository host with someone's credentials (TA-1 rule 1e).
  // The two scan pre-flights read the repository host to count files.
  "GET /repositories/:repoId/baseline/estimate": "project-write",
  "GET /repositories/:repoId/review/estimate": "project-write",
  // The gate override is its own policy (aegisOverrideService), unchanged;
  // outside the run's project it now answers 404 before the policy runs.
  "POST /runs/:id/security/override": "project-write",
  "POST /repositories/:repoId/baseline": "project-write",
  "POST /baseline-findings/:id/acknowledge": "project-write",
  "POST /baseline-scans/:id/push": "project-write",
  "POST /repositories/:repoId/review": "project-write",
  "POST /review-findings/:id/acknowledge": "project-write",

  // --- workspace admin ---
  // The rows about the caller's own personal projects (TA-8, auditVisibleCondition).
  "GET /audit/mine": "own",
  "GET /audit/mine/export.csv": "own",
  "GET /audit": "admin",
  "GET /audit/export.csv": "admin",
  // A fixed list of action names for the filter, no tenant data.
  "GET /audit/actions": "own",
  "GET /audit/verify": "admin",
  "PUT /team/sequence-policy": "admin",
  "GET /sequence-overrides": "admin",
  "GET /sequence-overrides/export.csv": "admin",
  "GET /sequence-overrides/:id": "admin",
  "PATCH /teams/:teamId/settings": "admin",
  "PUT /teams/:teamId/settings": "admin",
  "POST /teams/:teamId/invites": "admin",
  "GET /teams/:teamId/invites": "admin",
  "POST /teams/:teamId/invites/:inviteId/link": "admin",
  "POST /teams/:teamId/invites/:inviteId/resend": "admin",
  "DELETE /teams/:teamId/invites/:inviteId": "admin",
  "DELETE /teams/:teamId/members/:userId": "admin",
  "PATCH /teams/:teamId/members/:userId": "admin",
  "POST /teams/:teamId/integrations": "admin",
  "GET /teams/:teamId/connections": "admin",
  "POST /teams/:teamId/connections/:connection/move": "admin",
  // Project and repository settings (TA-3): an admin of the project's own
  // workspace, or the creator of a project that is not shared
  // (services/settingsAccess.ts). Creating a project, and the wizard's two
  // reads that use the workspace's connections, are the workspace's.
  "GET /projects/:id/jira-fields": "admin",
  "GET /repositories/:repoId/stack": "admin",
  "PATCH /projects/:id": "admin",
  "DELETE /projects/:id": "admin",
  // A personal project's creator, an admin of the target workspace (TA-8).
  "POST /projects/:id/move-to-workspace": "admin",
  "POST /projects/:id/knowledge/uploads": "admin",
  "POST /projects/:id/knowledge/uploads/:sourceId/complete": "admin",
  "PATCH /projects/:id/knowledge/:sourceId": "admin",
  "DELETE /projects/:id/knowledge/:sourceId": "admin",
  "POST /projects/:id/ui-style/extract": "admin",
  "PATCH /projects/:id/ui-style": "admin",
  "POST /projects/:id/domain/extract": "admin",
  "POST /repositories": "admin",
  "POST /repositories/:id/verify": "admin",
  "PATCH /repositories/:id": "admin",
  "DELETE /repositories/:id": "admin",
  "POST /repositories/:repoId/graph": "admin",
  "POST /repositories/:repoId/graph/rebuild": "admin",
  "POST /repositories/:repoId/dependencies/read": "admin",
  "POST /repositories/:repoId/code-index/rebuild": "admin",
  "PUT /projects/:id/vista-settings": "admin",
  "GET /plm/:provider/projects": "admin",
  "POST /repositories/estimate": "admin",
  "POST /projects": "admin",
  // Cost and usage, people, audit, policy and overrides (TA-6): an admin of
  // the active workspace, for its shared projects (resolveAdminScope).
  "GET /reports/planning-cost": "admin",
  "GET /reports/executive": "admin",
  "GET /reports/admin/parked-runs": "admin",
  "GET /reports/admin/repo-health": "admin",
  "GET /reports/admin/aegis-failures": "admin",
  "GET /reports/admin/aegis-overrides": "admin",
  "GET /reports/admin/baseline-scans": "admin",
  "GET /reports/admin/failed-by-stage": "admin",
  "GET /reports/admin/config-audit": "admin",
  "GET /reports/admin/access-changes": "admin",
};

/** The loaders a project-read route must call (services/access.ts). */
export const SHARED_CHECK_CALLS = [
  "projectAccess(",
  "runAccess(",
  "repositoryAccess(",
  "workItemAccess(",
  "readableProjectCondition(",
  "readableProjectIds(",
] as const;

/** The check a project-work route must make (projectWork.guard.test.ts). */
export const WORK_CHECK_CALLS = ["requireProjectWork(", "requireWorkItemWork(", "requireRunWork("] as const;

/** The checks an admin route must make (adminRoutes.guard.test.ts). */
export const ADMIN_CHECK_CALLS = [
  "requireAdmin",
  'req.teamRole !== "admin"',
  'req.teamRole === "admin"',
  "requireProjectAdmin(",
  "requireRepositoryAdmin(",
  "requireWorkspaceAdmin(",
  "resolveAdminScope(",
] as const;
