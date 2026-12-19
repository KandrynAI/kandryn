import { waitForDecision, type DecisionOutcome } from '@/lib/decisionWait';
import type { StackProfile } from '@/components/dc';
import type { RunEventDTO } from '../../../../shared/types/runEvent';
import type { MPackageRef, MRunPackages } from '../../../../shared/types/mPackages';
import type { RepoSetupChoice } from '../../../../shared/types/repoSetup';
import type { ChangePreview, ChangePreviewStatus } from '../../../../shared/types/changePreview';
import type { ActiveRun, ProjectCapabilities, RepositoryCapabilities, RunBusy, RunCapabilities } from '@/lib/capabilities';

/**
 * A timeline event (0044). Imported from shared/types rather than redeclared:
 * the taxonomy lives there precisely so the server that writes it and the UI
 * that renders it cannot drift.
 */
export type RunEvent = RunEventDTO;

export interface DevCopilotTask {
  id: number;
  externalId: string | null;
  source: string;
  type: string;
  title: string;
  description: string | null;
  acceptanceCriteria: string | null;
  priority: string;
  status: string;
  linkedCommit: string | null;
  repositoryId: number | null;
  createdAt: string;
  updatedAt: string;
  assignee?: string | null;
}

export interface Repository {
  id: number;
  name: string;
  provider: string;
  url: string | null;
  defaultBranch: string;
  projectId: number | null;
  needsReconfiguration: boolean;
  needsVerification: boolean;
  stackProfile: StackProfile | null;
  createdAt: string;
  /** What the viewer may do (TA-1). Present on GET /repositories/:id only. */
  capabilities?: RepositoryCapabilities;
  /** Files Kandryn never reads, kinds and counts only (M-0). GET /repositories/:id only; null shows nothing. */
  neverRead?: { total: number; kinds: Array<{ kind: string; count: number }> } | null;
}

export interface DiffLine {
  type: 'add' | 'del' | 'context';
  oldNumber: number | null;
  newNumber: number | null;
  content: string;
  intraline?: Array<[number, number]>;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface SuggestionFile {
  seq: number;
  op: 'create' | 'edit' | 'delete';
  filePath: string;
  content: string;
  /** Structured, server-computed diff (Phase 1 PR2). Null for a failed/deleted file. */
  diff?: DiffHunk[] | null;
  hunks?: Array<{ search: string; replace: string }> | null;
  sourceBlobSha?: string | null;
  resolved: boolean;
  applyStatus: 'pending' | 'applied' | 'failed';
  applyError?: string | null;
  /** Why the file did not apply, as a code (0058). Null when it applied, and on older rows. */
  applyReason?: string | null;
  /** The server's fixed sentence and action for `applyReason` (0058); null means the generic wording. */
  applyReasonCopy?: { reason: string; sentence: string; action: string } | null;
  /** Path repair lines from the server (Edit reliability 2): moved on an applied file, similar on a missing one. */
  pathRepairCopy?: { moved: string | null; similar: string | null } | null;
  /** Why this file falls outside the change plan (Phase 2). Null for a planned file. */
  deviationReason?: string | null;
  linesAdded: number;
  linesRemoved: number;
}

export interface SuggestionStats {
  filesChanged: number;
  added: number;
  removed: number;
}

export interface CodeSuggestion {
  agent: 'claude' | 'openai' | 'copilot' | 'antigravity';
  /** The suggestion's change set. Phase 0: always exactly one file. */
  files: SuggestionFile[];
  valid: boolean;
  stats: SuggestionStats;
  explanation: string;
  language: string;
  score?: number;
  recommendation?: string;
}

export class ApiError extends Error {
  status: number;
  /** Parsed JSON error body (e.g. `{ error, existingProjectId }`), when present. */
  body: unknown;
  constructor(message: string, status: number, body?: unknown) {
    super(message);
    this.status = status;
    this.body = body;
    this.name = 'ApiError';
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let body: unknown;
    try {
      body = await res.json();
      if (body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string') {
        msg = (body as { error: string }).error;
      }
    } catch { /* ignore */ }
    throw new ApiError(msg, res.status, body);
  }
  return res.json() as Promise<T>;
}

export function fetchTasks(): Promise<DevCopilotTask[]> {
  return request<DevCopilotTask[]>('/api/tasks');
}

export interface RepositoryGraphStatus {
  built: boolean;
  builtAt: string | null;
  nodeCount: number | null;
  stale: boolean;
  // 'stale' is set when the repo URL changed after the build — the graph is kept
  // but retrieval refuses it (tree-only) until a rebuild succeeds.
  status: 'idle' | 'queued' | 'indexing' | 'succeeded' | 'failed' | 'stale';
  /** The fixed sentence for a stored failure code (M-0), never service text. */
  error: string | null;
  failure?: { code: string; sentence: string; action: string } | null;
  reference?: string | null;
}

export function fetchRepositoryGraphStatus(repoId: number): Promise<RepositoryGraphStatus> {
  return request<RepositoryGraphStatus>(`/api/repositories/${repoId}/graph`);
}

export function uploadRepositoryGraph(
  repoId: number,
  graph: unknown,
): Promise<{ nodeCount: number; edgeCount: number; message: string }> {
  return request(`/api/repositories/${repoId}/graph`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ graph }),
  });
}

/**
 * Ask the Graphify microservice to re-index this repo (Phase 3). Resolves 202
 * (indexing started); throws ApiError 503 when no microservice is configured —
 * callers should fall back to prompting a manual graph.json upload.
 */
export function rebuildRepositoryGraph(
  repoId: number,
): Promise<{ status: string; message: string }> {
  return request(`/api/repositories/${repoId}/graph/rebuild`, { method: 'POST' });
}

export function fetchRepositories(projectId?: number): Promise<Repository[]> {
  const q = projectId != null ? `?projectId=${projectId}` : '';
  return request<Repository[]>(`/api/repositories${q}`);
}

/**
 * Connect a repository.
 *
 * Hand-written rather than the generated `useCreateRepository`, because the
 * setup choice cannot be added to CreateRepositoryBody: that schema is orval
 * output marked do not edit manually, and the OpenAPI spec is the legacy task
 * flow. The server parses `setup` alongside the generated body for the same
 * reason.
 */
export function connectRepository(data: {
  name: string;
  provider: string;
  url: string;
  defaultBranch: string;
  projectId: number;
  stackProfile?: Record<string, string>;
  /** What to do once it is connected (0048). */
  setup?: RepoSetupChoice;
}): Promise<Repository> {
  return request<Repository>('/api/repositories', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

// Clear a repository's needs_verification flag once the user confirms a
// migration-cloned repo points at the right codebase (0020).
export function verifyRepository(id: number): Promise<Repository> {
  return request<Repository>(`/api/repositories/${id}/verify`, { method: 'POST' });
}

export function redetectStack(repoId: number): Promise<StackProfile> {
  return request<StackProfile>(`/api/repositories/${repoId}/stack`);
}

export function generateSuggestions(taskId: number, refinementPrompt?: string): Promise<CodeSuggestion[]> {
  return request<CodeSuggestion[]>(`/api/tasks/${taskId}/suggestions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(refinementPrompt ? { refinePrompt: refinementPrompt } : {}),
  });
}

export function commitCode(taskId: number, filePath: string, code: string, commitMessage: string): Promise<{ commitHash: string; prUrl: string }> {
  return request<{ commitHash: string; prUrl: string }>(`/api/tasks/${taskId}/commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filePath, code, commitMessage }),
  });
}

export function completeTask(taskId: number, commitHash: string): Promise<{ success: boolean }> {
  return request<{ success: boolean }>(`/api/tasks/${taskId}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ commitHash }),
  });
}

/* ---- Projects / PLM hierarchy (Phase 1) ---- */

export type PlmProvider = 'jira' | 'azure-devops';

export interface Project {
  id: number;
  name: string;
  plmProvider: PlmProvider;
  plmProjectKey: string | null;
  plmProjectName: string | null;
  /** @deprecated (0020) — resolve a project's repo via GET /repositories?projectId. */
  repositoryId: number | null;
  defaultTarget: 'story' | 'task';
  /** Confidence gate threshold (Phase 4), 0–1. numeric → arrives as a string. */
  confidenceThreshold: string;
  /** Per-provider pinned generation model (governance item 2). null = unpinned. */
  pinnedClaudeModel: string | null;
  pinnedOpenaiModel: string | null;
  /** Segregation of duties (governance item 6): trigger-er can't self-approve. */
  requireSecondApprover: boolean;
  /**
   * What the wizard asked for at creation (0048), remembered as the default the
   * connect form arrives on. Null for a project created before the column.
   */
  setupChoice: RepoSetupChoice | null;
  /** The Jira custom field acceptance criteria are read from (0057); null = description only. */
  jiraAcFieldId?: string | null;
  jiraAcFieldName?: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
  counts?: { open: number; running: number; review: number };
  /** Not shared with a workspace (TA-8): its creator's alone, labelled "Personal". */
  personal?: boolean;
  /** The viewer's role on this project (TA-1). Present on GET /projects/:id. */
  role?: 'admin' | 'member' | 'creator';
  /** What the viewer may do here (TA-1). Read through `projectCaps`. */
  capabilities?: ProjectCapabilities;
}

export interface PlmProjectRef {
  key: string;
  name: string;
}

export interface WorkItem {
  id: number;
  externalId: string | null;
  source: string;
  type: string;
  itemType: 'epic' | 'story' | 'task' | 'bug' | 'test_case';
  title: string;
  description: string | null;
  acceptanceCriteria: string | null;
  /** Where the criteria came from (0057); null when not recorded. */
  acceptanceCriteriaSource?: 'kandryn' | 'jira_field' | 'jira_description' | null;
  priority: string;
  status: string;
  linkedCommit: string | null;
  repositoryId: number | null;
  projectId: number | null;
  parentId: number | null;
  plmUrl: string | null;
  plmStatus: string | null;
  createdAt: string;
  updatedAt: string;
  /** The run queued or running on this item, and who started it (TA-5). Board list only. */
  activeRun?: ActiveRun | null;
  /** Other runs on the same repository that change the same files as this item's runs. Board list only. */
  overlaps?: RunOverlap[];
  /** Further overlapping runs the board counted but did not carry (at most five are carried). Board list only. */
  moreOverlaps?: number;
}

/**
 * Another run on the same repository that names at least one of the same
 * files. Information only: it never blocks anything. Display names only.
 */
export interface RunOverlap {
  runId: number;
  workItem: { id: number; externalId: string | null; title: string };
  startedBy: string;
  startedByMe: boolean;
  state: 'running' | 'parked' | 'awaiting_commit' | 'pull_request';
  sharedFiles: string[];
  /** Shared files beyond the ones listed. */
  moreFiles: number;
}

export function fetchProjects(): Promise<Project[]> {
  return request<Project[]>('/api/projects');
}

export function fetchProject(id: number): Promise<Project> {
  return request<Project>(`/api/projects/${id}`);
}

/** A Jira custom field acceptance criteria can be read from (0057). */
export interface JiraCriteriaField {
  id: string;
  name: string;
}

/** The project's Jira text fields, for the acceptance criteria picker, and the current choice. */
export function fetchJiraCriteriaFields(
  projectId: number,
): Promise<{ fields: JiraCriteriaField[]; current: JiraCriteriaField | null }> {
  return request(`/api/projects/${projectId}/jira-fields`);
}

export function updateProject(
  id: number,
  data: {
    name?: string;
    repositoryId?: number;
    confidenceThreshold?: number;
    pinnedClaudeModel?: string | null;
    pinnedOpenaiModel?: string | null;
    requireSecondApprover?: boolean;
    jiraAcField?: JiraCriteriaField | null;
  },
): Promise<Project> {
  return request<Project>(`/api/projects/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export async function deleteProject(id: number, confirmName: string): Promise<void> {
  const res = await fetch(`/api/projects/${id}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirmName }),
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let body: unknown;
    try {
      body = await res.json();
      const error = (body as { error?: unknown } | null)?.error;
      if (typeof error === 'string') msg = error;
    } catch { /* ignore */ }
    throw new ApiError(msg, res.status, body);
  }
}

export function createProject(data: {
  name: string;
  plmProvider: PlmProvider;
  plmProjectKey: string;
  repositoryId?: number;
  /** What to do with the repository once there is one (0048). */
  setup?: RepoSetupChoice;
}): Promise<Project> {
  return request<Project>('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export function fetchPlmProjects(provider: PlmProvider): Promise<PlmProjectRef[]> {
  return request<PlmProjectRef[]>(`/api/plm/${provider}/projects`);
}

export function fetchProjectWorkItems(projectId: number): Promise<WorkItem[]> {
  return request<WorkItem[]>(`/api/projects/${projectId}/work-items`);
}

export function backfillProjects(): Promise<{ created: number; attached: number; skipped: number }> {
  return request<{ created: number; attached: number; skipped: number }>('/api/projects/backfill', {
    method: 'POST',
  });
}

export interface SyncSummary {
  created: number;
  updated: number;
  unchanged: number;
  conflicts: number;
  /** Items edited in Kandryn while the sync ran: kept as edited (TA-4). */
  deferred?: number;
}

export function syncProject(projectId: number): Promise<SyncSummary> {
  return request<SyncSummary>(`/api/projects/${projectId}/sync`, { method: 'POST' });
}

/* ---- Runs / scheduling (Phase 3) ---- */

export type RunStatus =
  | 'scheduled'
  | 'queued'
  | 'running'
  // Parked by the confidence gate (Phase 4) — awaits a human decision.
  | 'awaiting_review'
  | 'succeeded'
  | 'failed'
  | 'canceled';

export interface Run {
  id: number;
  userId: string;
  projectId: number;
  workItemId: number;
  /** Repository this run targets, snapshotted at creation (0020). */
  repositoryId: number | null;
  status: RunStatus;
  trigger: 'manual' | 'scheduled';
  refinePrompt: string | null;
  autoCommit: boolean;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** The fixed sentence for why the run stopped. Never the raw error: the server replaces it. */
  error: string | null;
  /** Why the run stopped, as a code, a sentence and an action. Null when it did not fail. */
  failure?: FailureCopy | null;
  prUrl: string | null;
  commitHash: string | null;
  committedSuggestionId: number | null;
  /** Who triggered the run (0032). Null on runs predating it. */
  runByUserId?: string | null;
  /** Who approved a parked plan, and when (governance item 6). A display
   *  name since TA-8: the user id no longer leaves the server. */
  approvedByName?: string | null;
  /** Display name of who started the run (TA-8), on the runs list. */
  startedByName?: string | null;
  approvedAt?: string | null;
  usedGraphContext?: boolean;
  stackDesc?: string | null;
  /** Agents that threw instead of answering (0039). Absent when all replied. */
  agentFailures?: AgentFailureView[] | null;
  /** M-1: set when generation saw no file from the repository; an amber note, never a failure. */
  noRepositoryFiles?: FailureCopy | null;
  /**
   * What project context this run's prompts carried (0040). Identifiers and
   * counts only — never the pack text. Null when the run carried none.
   */
  contextManifest?: {
    /** 1 = parent chain + references only; 2 adds `uiStyle` (0042). */
    version: 1 | 2;
    compiledAt: string;
    budgetTokens: number;
    usedTokens: number;
    truncated: boolean;
    sections: Array<{
      kind: 'parent_chain' | 'reference_material';
      included: number;
      available: number;
      truncated: boolean;
      refs: string[];
    }>;
    /** Present only when the run's generation prompt carried the style guide. */
    uiStyle?: {
      profileId: number;
      revision: number;
      injected: true;
      approxTokens: number;
    };
  } | null;
  review?: ReviewResult | null;
  reviewStatus?: 'pending' | 'running' | 'done' | 'failed' | null;
  securityScan?: AegisScanResult | null;
  securityScanStatus?: 'pending' | 'running' | 'done' | 'failed' | 'skipped' | null;
  securityGate?: 'approved' | 'blocked' | 'pending' | null;
  runbook?: string | null;
  runbookStatus?: 'pending' | 'running' | 'done' | 'failed' | null;
  runbookTarget?: string | null;
  runbookUrl?: string | null;
  parentRunId?: number | null;
  triggerContext?: string | null;
  createdAt: string;
}

export interface RemediateResponse {
  ticketKey: string;
  ticketUrl: string;
  newRunId: number | null;
  action: 'push' | 'remediate-now';
  message: string;
  alreadyPushed?: boolean;
}

export function remediateAegisFinding(
  runId: number,
  findingId: string,
  action: 'push' | 'remediate-now',
  issueType?: 'bug' | 'subtask',
): Promise<RemediateResponse> {
  return request<RemediateResponse>(`/api/runs/${runId}/security/remediate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ findingId, action, issueType }),
  });
}

export type RunbookTarget = 'markdown' | 'confluence' | 'notion';

export function runNarratia(
  runId: number,
  target: RunbookTarget,
): Promise<{ runbook: string; url: string | null; target: string; sections?: string[] }> {
  return request(`/api/runs/${runId}/runbook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target }),
  });
}

export type SecuritySeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface AegisFinding {
  id: string;
  severity: SecuritySeverity;
  owasp: string;
  /** The changed file this finding is in (assigned from the scanned file). */
  filePath?: string;
  title: string;
  detail: string;
  lineRef?: string;
  /** The checked line number (SEC-1). */
  line?: number;
  /** Where the finding sits relative to the change, decided by the server (SEC-1). Absent on older scans. */
  origin?: 'introduced' | 'existing' | 'unknown';
  remediation: string;
  cveRef?: string;
  /** The rule pack rule the scanner cited (SD-2). Absent on older scans. */
  ruleId?: string;
  /** The OWASP 2025 category (SD-2). Absent on older scans. */
  owasp2025?: string;
  plmTicketUrl?: string;
  plmTicketKey?: string;
  pushedToBoard?: boolean;
  remediationRunId?: number;
  remediationStatus?: 'pending' | 'running' | 'committed' | 'failed';
}

export interface AegisObservation {
  filePath: string;
  title: string;
  detail: string;
  lineRef?: string;
}

export interface AegisScanResult {
  summary: string;
  findings: AegisFinding[];
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  gateDecision: 'approved' | 'blocked';
  gateReason: string;
  /** Per-file coverage (fail-closed gate). Optional for legacy single-file scans. */
  scannedFiles?: string[];
  unscannedFiles?: string[];
  filesTotal?: number;
  filesScanned?: number;
  /** Model that produced this gate decision. Absent on scans predating the field. */
  model?: string;
  /** Why the default model was not used. Null/absent on the normal path. */
  modelFallbackReason?: string | null;
  /** Notes that are not vulnerabilities; never counted (SEC-1). */
  observations?: AegisObservation[];
  /** Files whose changed parts did not all fit the scan (SEC-1). */
  partialFiles?: Array<{ filePath: string; unsentRanges: Array<[number, number]> }>;
  generatedAt: string;
}

/** Start the scan, or with `again` replace a finished one ("Scan again", SEC-1). */
export function runAegisScan(runId: number, again = false): Promise<{ scan: AegisScanResult }> {
  return request<{ scan: AegisScanResult }>(`/api/runs/${runId}/security`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(again ? { again: true } : {}),
  });
}

/** A recorded override of a blocked Aegis gate (0034). */
export interface AegisOverrideRow {
  id: number;
  runId: number;
  projectId: number | null;
  /** Display names since TA-8, never user ids. */
  overriddenByName: string;
  triggeredByName: string | null;
  sameActor: boolean | null;
  secondApproverRequired: boolean;
  reason: string;
  gateReason: string | null;
  criticalCount: number;
  highCount: number;
  unscannedCount: number;
  unscannedFiles: string[];
  /**
   * Whether the GitHub check actually flipped to passing. False for a non-GitHub
   * repo or a missing token — the override is recorded either way, but the merge
   * is not unblocked and the UI must say so.
   */
  statusReposted: boolean;
  createdAt: string;
}

/** Server-side preflight: may this user override, and if not, why. */
export interface OverridePolicy {
  requireSecondApprover: boolean;
  /** Is the viewer the person who triggered this run? Null = unknown (legacy run). */
  sameActor: boolean | null;
  canOverride: boolean;
  blockedReason: string | null;
}

export function fetchSecurityOverrides(
  runId: number,
): Promise<{ overrides: AegisOverrideRow[]; policy: OverridePolicy }> {
  return request(`/api/runs/${runId}/security/overrides`);
}

export function overrideSecurityGate(
  runId: number,
  reason: string,
): Promise<{ override: AegisOverrideRow; statusReposted: boolean; sameActor: boolean }> {
  return request(`/api/runs/${runId}/security/override`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
}

export interface ReviewFinding {
  type: 'strength' | 'gap' | 'risk';
  title: string;
  detail: string;
  acRef?: string;
  severity?: 'low' | 'medium' | 'high';
  /** The changed file this finding concerns, when file-specific. */
  filePath?: string;
}

export interface ReviewResult {
  summary: string;
  acCoverage: { covered: string[]; missed: string[]; partial: string[] };
  findings: ReviewFinding[];
  reviewerNote: string;
  generatedAt: string;
}

export interface ScoreDimension {
  score: number;
  weight: number;
  verdict: 'strong' | 'adequate' | 'weak';
  reason: string;
}

export interface ScoreBreakdown {
  correctness: ScoreDimension;
  readability: ScoreDimension;
  minimalDiff: ScoreDimension; // reframed as plan-relative "diff proportionality" (Phase 3)
  conventions: ScoreDimension;
  acCoverage: ScoreDimension;
  // Static cross-file coherence (Phase 3), injected mechanically. Optional for
  // older runs / single-file changes.
  coherence?: ScoreDimension;
  // Behaviour signals (weight 0 — informational). Optional for older runs.
  ambiguityHandling?: ScoreDimension;
  surgicalPrecision?: ScoreDimension;
  overallNarrative: string;
  recommendation: 'Recommended' | 'Alternative';
  confidence: number;
  confidenceReason: string;
  /** M-3e: the candidates made the same change, scored once; no confidence figure. */
  sameChange?: boolean;
}

/** A cross-file coherence finding (Phase 3), mirrors shared/types/coherence.ts. */
export interface CoherenceFinding {
  check: 'interface_impl' | 'type_resolution' | 'caller_callee' | 'imports';
  severity: 'error' | 'warning';
  filePath: string;
  line?: number;
  message: string;
  relatedFilePath?: string;
}

export type CoherenceStatus = 'passed' | 'warnings' | 'failed';

/** Why something failed, as fixed copy chosen by the server (`services/failureCopy.ts`). */
export interface FailureCopy {
  code: string;
  sentence: string;
  action: string;
}

/** One agent that produced nothing on a run. */
export interface AgentFailureView extends FailureCopy {
  agent: string;
  /** M-3c: one plain line on what went wrong (sizes, cut off, wrong shape), from safe facts only. */
  reason?: string;
}

export interface RunSuggestion {
  id: number;
  runId: number;
  agent: 'claude' | 'openai' | 'copilot' | 'antigravity';
  /** Exact generation model (governance item 2). null on pre-instrumentation rows. */
  model?: string | null;
  /** The change set (0022). Phase 0: one file. */
  files: SuggestionFile[];
  /** @deprecated (0022) — read `files`. Null for suggestions created after 0022. */
  code: string | null;
  explanation: string;
  /** @deprecated (0022) — read `files`. */
  filePath: string | null;
  language: string;
  score: number | null;
  recommendation: string | null;
  scoreBreakdown?: ScoreBreakdown | null;
  scoreNarrative?: string | null;
  // Static coherence check (Phase 3). numeric column → score arrives as a
  // string; null for older runs / single-file / non-C# changes.
  coherenceScore?: string | null;
  coherenceStatus?: CoherenceStatus | null;
  coherenceFindings?: CoherenceFinding[] | null;
  testCases?: TestCase[];
  testScript?: TestScript | null;
  /**
   * Change preview (PV-1): which kinds of change this suggestion contains.
   * Null on rows written before the feature, and on a row whose stored preview
   * did not validate on the way out.
   */
  preview?: ChangePreview | null;
  previewStatus?: ChangePreviewStatus | null;
  /** Set when the change did not apply cleanly: why, and what to do. */
  applyFailure?: FailureCopy | null;
  /** M runs only (M-3a): the person checks, the needed list and notes, all written by the server. */
  mView?: MChangeView | null;
  /** M-3c: the planner or an agent proposed no routine change; `explanation` is why. */
  mDeclined?: boolean;
  mDeclinedBy?: 'planner' | 'agent' | null;
  /** M-3c: an M change ranking never scored; it cannot be committed. */
  mNotScored?: FailureCopy | null;
  /** M-3d: packages this candidate changed that the plan did not name. */
  mStrays?: MPackageRef[] | null;
  createdAt: string;
}

/** What a person must still do for an M change (M-3a). Every line is server-written. */
export interface MChangeView {
  checks: string[];
  needed: string[];
  notes: string[];
  earlyAccess: string;
  /** Kandryn's text checks on the candidate's routines (M-4). Absent from a server before M-4. */
  standards?: MStandardsView | null;
}

/** One finding of Kandryn's text checks (M-4): routine, line and our own description. Never the line's text. */
export interface MStandardsLine {
  routine: string;
  line: number;
  severity: 'fatal' | 'standard' | 'warning' | 'refuse';
  severityWord: string;
  ruleId: string;
  description: string;
  section: string | null;
}

/** The "Standards checks" section for one M candidate (M-4). Every sentence is the server's. */
export interface MStandardsView {
  heading: string;
  state: 'new' | 'existing_only' | 'clean' | 'not_checked' | 'not_run' | 'no_routine';
  summary: string;
  newFindings: MStandardsLine[];
  existingCount: number;
  existingLine: string | null;
  existing: MStandardsLine[];
  notChecked: { routine: string; reference: string }[];
  notCheckedCopy: FailureCopy | null;
  counts: { newFatal: number; newStandard: number };
}

export interface RunWorkItemSummary {
  externalId: string | null;
  source: string | null;
  /** Whether the item has acceptance criteria, as the behavior table numbers them. Never the text. */
  hasAcceptanceCriteria?: boolean;
}

export interface RunPlanFile {
  id: number;
  seq: number;
  op: 'create' | 'edit' | 'delete';
  filePath: string;
  rationale: string;
  symbols: string[] | null;
  addedByUser: boolean;
  addedSource: 'autocomplete' | 'manual' | null;
  inCandidates: boolean | null;
}

/** The change plan for a run (Phase 2). Present once planning has run. */
export interface RunPlan {
  id: number;
  revision: number;
  // 'awaiting_review' (Phase 4): parked by the confidence gate before generation.
  status: 'planning' | 'ready' | 'edited' | 'failed' | 'awaiting_review';
  notes: string | null;
  retrievalMode: 'graph' | 'keyword' | 'code_index' | null;
  graphAgeHours: number | null;
  error: string | null;
  files: RunPlanFile[];
  // Confidence gate (Phase 4). Null on plans predating it.
  confidenceScore: number | null;
  confidenceSignals: ConfidenceSignals | null;
  /** One-line, signal-derived reason for the awaiting-review banner. */
  confidenceReason: string | null;
}

/** Raw inputs the confidence score was computed from (Phase 4). */
export interface ConfidenceSignals {
  scoreGap: number | null;
  topScore: number | null;
  secondScore: number | null;
  retrievalMode: 'graph' | 'keyword' | 'code_index';
  candidateCount: number;
  countAboveFloor: number;
  floor: number;
  target: number;
  density: number;
  historicalPriorCount: number;
  weights: { gap: number; mode: number; density: number; historical: number };
  perSignal: { gap: number | null; mode: number; density: number; historical: number | null };
  weakestSignal: 'gap' | 'mode' | 'density' | 'historical' | null;
}

/** A file in a plan-revision request (Edit plan). */
export interface RevisionFileInput {
  op: 'create' | 'edit' | 'delete';
  path: string;
  rationale: string;
  symbols?: string[];
  addedByUser?: boolean;
  addedSource?: 'autocomplete' | 'manual';
}

export interface RunDetail {
  run: Run;
  suggestions: RunSuggestion[];
  /** Present on GET /runs/:id; used to gate PLM actions (e.g. test-case push). */
  workItem?: RunWorkItemSummary | null;
  /** The current change plan (Phase 2). Null when the run predates planning. */
  plan?: RunPlan | null;
  /** What the viewer may do on this run (TA-1). Read through `runCaps`. */
  capabilities?: RunCapabilities;
  /** Actions another person is doing on this run right now (TA-5), by display name. */
  busy?: RunBusy;
  /** The display name of the person who started the run (TA-5). */
  startedBy?: string | null;
  /** Other runs on the same repository that change the same files. */
  overlaps?: RunOverlap[];
  /** Set for a run on an M repository (M-3a): the early access line. */
  mRun?: {
    earlyAccess: string;
    noChange?: FailureCopy | null;
    previewUnavailable?: FailureCopy | null;
    /** M-3d: the packages the run touches; null where M generation is off. */
    packages?: (MRunPackages & { unavailable?: FailureCopy | null }) | null;
    packageStray?: FailureCopy | null;
  } | null;
}

/**
 * Start a run for a work item. Omit `scheduledAt` to run inline (resolves once
 * the pipeline finishes, returning the completed run + suggestions). Pass an ISO
 * UTC `scheduledAt` to schedule it — the response is a `scheduled` run with no
 * suggestions yet.
 */
export function createRun(
  workItemId: number,
  opts: {
    refinePrompt?: string;
    autoCommit?: boolean;
    scheduledAt?: string;
    // Remediation re-run: links the new run to the source run whose review it addresses.
    parentRunId?: number;
    triggerContext?: 'remediation';
    /** Run-order override (0038). Re-verified server-side; never trusted. */
    sequence?: SequenceOverrideInput;
  } = {},
): Promise<RunDetail | Run> {
  return request<RunDetail | Run>(`/api/work-items/${workItemId}/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(opts),
  });
}

/**
 * Execute a queued run (0044 PR3).
 *
 * Deliberately NOT awaited by callers: the request stays open for the whole run
 * (minutes), and the point of splitting it out of creation is that the client
 * can open the run page and watch the timeline while it is in flight. The run
 * row is the source of truth, so a response nobody reads loses nothing — and a
 * second call is answered 202 rather than executing twice.
 */
export function executeRunNow(runId: number): Promise<unknown> {
  return request<unknown>(`/api/runs/${runId}/execute`, { method: 'POST' });
}

/**
 * Create a run and start it, without waiting for it to finish.
 *
 * The one place the create-then-execute pair lives, so no caller can create a
 * run and forget to start it — which would leave it `queued` until the
 * dispatcher reaps it. `createRun` on its own is for scheduling, where there is
 * nothing to execute yet.
 */
export async function startRunNow(
  workItemId: number,
  opts: Parameters<typeof createRun>[1] = {},
): Promise<{ id: number }> {
  const res = await createRun(workItemId, { ...opts, scheduledAt: undefined });
  const id = 'run' in res ? res.run.id : res.id;
  // Fire and forget. A rejection here is not the caller's to handle: the run
  // either reaches a terminal state on its own row, or the dispatcher reaps it.
  void executeRunNow(id).catch(() => {});
  return { id };
}

/** Model-assisted: draft an editable refinement prompt from a run's Veria review. */
export function fetchRemediationDraft(runId: number): Promise<{ draft: string }> {
  return request<{ draft: string }>(`/api/runs/${runId}/remediation-draft`, { method: 'POST' });
}

/** Re-run a work item: create it, start it, and hand back the new run's id. */
export async function reRunItem(workItemId: number): Promise<{ id: number }> {
  return startRunNow(workItemId);
}

/** One page of a run's timeline (0044). `sinceSeq` is exclusive. */
export interface RunEventsPage {
  events: RunEvent[];
  nextSeq: number;
  hasMore: boolean;
  runStatus: RunStatus;
  startedAt: string | null;
  finishedAt: string | null;
}

export function fetchRunEvents(runId: number, sinceSeq = 0, limit?: number): Promise<RunEventsPage> {
  const q = new URLSearchParams({ since_seq: String(sinceSeq) });
  if (limit) q.set('limit', String(limit));
  return request<RunEventsPage>(`/api/runs/${runId}/events?${q.toString()}`);
}

/** Recent runs for a single work item (server caps this at 10). */
export function fetchRunsForItem(workItemId: number): Promise<Run[]> {
  return request<Run[]>(`/api/runs?workItemId=${workItemId}`);
}

export function fetchRuns(params: { projectId?: number; status?: RunStatus; limit?: number } = {}): Promise<Run[]> {
  const q = new URLSearchParams();
  if (params.projectId != null) q.set('projectId', String(params.projectId));
  if (params.status) q.set('status', params.status);
  if (params.limit != null) q.set('limit', String(params.limit));
  const qs = q.toString();
  return request<Run[]>(`/api/runs${qs ? `?${qs}` : ''}`);
}

export function fetchRun(runId: number): Promise<RunDetail> {
  return request<RunDetail>(`/api/runs/${runId}`);
}

export function cancelRun(runId: number): Promise<Run> {
  return request<Run>(`/api/runs/${runId}/cancel`, { method: 'POST' });
}

/** Repository path list for plan-edit autocomplete (Phase 2 PR3). */
export function fetchRunTree(runId: number): Promise<{ paths: string[] }> {
  return request<{ paths: string[] }>(`/api/runs/${runId}/tree`);
}

/**
 * Apply plan edits → new revision → regeneration (Phase 2 PR3).
 *
 * The server starts the regeneration itself, inside this request (run safety
 * 2), so the request answers only when it is done and the browser sends no
 * follow-up. This waits for the answer or for the run to show it has started,
 * whichever comes first; a refusal is thrown. `revision` is null when the run
 * started before the answer arrived.
 */
export async function reviseRunPlan(runId: number, files: RevisionFileInput[]): Promise<{ revision: number | null; outcome: DecisionOutcome<unknown>['kind'] }> {
  const sent = request<{ planId: number; revision: number }>(`/api/runs/${runId}/plan/revise`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ files }),
  });
  const out = await waitForDecision(sent, async () => ['queued', 'running'].includes((await fetchRun(runId)).run.status));
  return { revision: out.kind === 'answered' ? out.value.revision : null, outcome: out.kind };
}

/**
 * Approve a parked (awaiting_review) plan → generate as-is (Phase 4).
 *
 * The server starts the run in the approving request (run safety 2), so there
 * is no second request for a closed tab to lose. This waits for the answer or
 * for the run to leave review, whichever comes first; a refusal is thrown.
 */
export async function approveRunPlan(runId: number): Promise<DecisionOutcome<unknown>['kind']> {
  const sent = request<{ status: string }>(`/api/runs/${runId}/plan/approve`, { method: 'POST' });
  const out = await waitForDecision(sent, async () => (await fetchRun(runId)).run.status !== 'awaiting_review');
  return out.kind;
}

/**
 * The person's own agent preference, and what the workspace permits.
 *
 * Carries no key material and no environment variable name, in either
 * direction. `allowPersonalCredentials` and `workspaceSource` are the
 * workspace's, read-only here: My account needs them to know whether to show
 * the personal credential sections at all.
 */
export interface AgentPreferenceState {
  preference: 'own' | 'workspace';
  allowPersonalCredentials: boolean;
  workspaceSource: 'kandryn' | 'workspace_keys';
  platformAvailable: boolean;
  hasWorkspace: boolean;
  /**
   * Whether the caller created any project that is not shared with a
   * workspace (TA-3). Personal credentials are used on those and nowhere
   * else, so My account offers them only when this is true.
   */
  hasPersonalProjects: boolean;
}

export function fetchAgentPreference(): Promise<AgentPreferenceState> {
  return request<AgentPreferenceState>('/api/config/agents');
}

export function saveAgentPreference(preference: 'own' | 'workspace'): Promise<{ preference: string }> {
  return request<{ preference: string }>('/api/config/agents', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ preference }),
  });
}

/** The two settings a workspace admin owns. `canEdit` is the server's word, not a guess. */
export interface WorkspaceSettingsState {
  agentKeySource: 'kandryn' | 'workspace_keys';
  allowPersonalCredentials: boolean;
  platformAvailable: boolean;
  canEdit: boolean;
}

export function fetchWorkspaceSettings(teamId: number): Promise<WorkspaceSettingsState> {
  return request<WorkspaceSettingsState>(`/api/teams/${teamId}/settings`);
}

export function saveWorkspaceSettings(
  teamId: number,
  patch: Partial<Pick<WorkspaceSettingsState, 'agentKeySource' | 'allowPersonalCredentials'>>,
): Promise<WorkspaceSettingsState> {
  return request<WorkspaceSettingsState>(`/api/teams/${teamId}/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

/** Reject a parked plan → the run ends canceled, no suggestions (Phase 4). */
export function rejectRunPlan(runId: number): Promise<{ status: string }> {
  return request<{ status: string }>(`/api/runs/${runId}/plan/reject`, { method: 'POST' });
}

/**
 * Draw (or redraw) the screen mockup for one suggestion: one agent call on the
 * run owner's key. Answers 200 with the stored drawing, 202 while another
 * request is drawing; a 424 carries the no-key message.
 */
export function drawScreenMockup(runId: number, suggestionId: number, redraw: boolean): Promise<{ mockup: unknown }> {
  return request<{ mockup: unknown }>(`/api/runs/${runId}/suggestions/${suggestionId}/screen-mockup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redraw }),
  });
}

/**
 * Ask for a suggestion's behavior table (change preview step 3). 200 with the
 * table, 202 while another request prepares it, 409 when the suggestion did
 * not apply or changes no business behavior, 424 with no agent key.
 */
export function prepareBehaviorTable(runId: number, suggestionId: number, redo: boolean): Promise<{ table: unknown }> {
  return request<{ table: unknown }>(`/api/runs/${runId}/suggestions/${suggestionId}/behavior-table`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redo }),
  });
}

/** Trigger the Veria review agent for a committed run. */
export function runReview(runId: number): Promise<{ review: ReviewResult }> {
  return request<{ review: ReviewResult }>(`/api/runs/${runId}/review`, { method: 'POST' });
}

export function commitRunSuggestion(
  runId: number,
  suggestionId: number,
  commitMessage?: string,
  override?: boolean,
): Promise<{ commitHash: string; prUrl: string }> {
  const body: { suggestionId: number; commitMessage?: string; override?: boolean } = { suggestionId };
  if (commitMessage) body.commitMessage = commitMessage;
  if (override) body.override = true;
  return request<{ commitHash: string; prUrl: string }>(`/api/runs/${runId}/commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/* ---- Two-way work item creation (Phase 4) ---- */

export type CreatableItemType = 'epic' | 'story' | 'task' | 'bug';

export interface CreateWorkItemInput {
  itemType: CreatableItemType;
  title: string;
  description?: string;
  acceptanceCriteria?: string;
  parentId?: number;
  priority?: 'low' | 'medium' | 'high' | 'critical';
  pushToPlm?: boolean;
}

export function createWorkItem(projectId: number, input: CreateWorkItemInput): Promise<WorkItem> {
  return request<WorkItem>(`/api/projects/${projectId}/work-items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

export function updateWorkItem(
  workItemId: number,
  patch: Partial<{
    title: string;
    description: string;
    acceptanceCriteria: string;
    priority: 'low' | 'medium' | 'high' | 'critical';
    status: string;
    itemType: WorkItem['itemType'];
  }>,
): Promise<WorkItem> {
  return request<WorkItem>(`/api/work-items/${workItemId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

/**
 * Promote a local-only work item into the project's PLM (Jira/ADO). Returns the
 * now-linked work item (externalId/source/plmUrl populated). Throws ApiError:
 * 409 if already linked, 424 when the PLM isn't connected, 502 on a PLM API error.
 */
export function pushWorkItemToPlm(workItemId: number): Promise<WorkItem> {
  return request<WorkItem>(`/api/work-items/${workItemId}/push-to-plm`, { method: 'POST' });
}

export interface BreakdownChild {
  itemType: 'story' | 'task' | 'bug';
  title: string;
  description: string;
  acceptanceCriteria: string[];
}

export function breakdownWorkItem(workItemId: number): Promise<{ parentId: number; children: BreakdownChild[] }> {
  return request<{ parentId: number; children: BreakdownChild[] }>(`/api/work-items/${workItemId}/breakdown`, {
    method: 'POST',
  });
}

/* ---- Test generation & push-back (Phase 5) ---- */

export interface TestCase {
  id: string;
  title: string;
  priority: 'high' | 'medium' | 'low';
  type: 'happy-path' | 'edge-case' | 'failure';
  given: string;
  when: string;
  then: string;
  assertion: string;
  tags: string[];
  selected?: boolean; // client-side only, not persisted
  // Set once the case has been pushed to the PLM (persisted server-side).
  plmKey?: string;
  plmUrl?: string;
}

export interface PushedTestCase {
  testCaseId: string;
  plmUrl: string;
  plmKey: string;
}

export interface TestScript {
  filePath: string;
  code: string;
  framework: string;
}

export interface GeneratedTests {
  testCases: TestCase[];
  testScript: TestScript;
}

export function generateTests(workItemId: number): Promise<GeneratedTests> {
  return request<GeneratedTests>(`/api/work-items/${workItemId}/tests/generate`, { method: 'POST' });
}

export function commitTestScript(
  workItemId: number,
  filePath: string,
  code: string,
): Promise<{ commitHash: string; prUrl: string | null }> {
  return request<{ commitHash: string; prUrl: string | null }>(`/api/work-items/${workItemId}/tests/commit-script`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filePath, code }),
  });
}

export function pushTestCases(
  workItemId: number,
  testCases: TestCase[],
): Promise<{ pushed: PushedTestCase[] }> {
  return request<{ pushed: PushedTestCase[] }>(
    `/api/work-items/${workItemId}/tests/push`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ testCases }),
    },
  );
}

/* ---- Reporting dashboard (Phase 3) ---- */

export interface ChartSeries {
  labels: string[];
  data: (number | null)[];
}

export interface StackedSeries {
  labels: string[];
  datasets: { label: string; data: number[] }[];
}

export interface BacklogSeries {
  labels: string[];
  created: number[];
  completed: number[];
}

export interface ReportData {
  range: { days: number; since: string; until: string };
  /** How many projects the report covers (TA-6). */
  projects: number;
  kpis: {
    totalRuns: number;
    successRate: number;
    prsOpened: number;
    committedRuns: number;
    avgTimeToPrHours: number | null;
    securityFindings: number;
  };
  charts: {
    runVolumeByWeek: ChartSeries;
    outcomes: ChartSeries;
    timeToPrDaily: ChartSeries;
    agentWinRate: ChartSeries;
    scoreTrend: ChartSeries;
    securityByOwasp: StackedSeries;
    workItemsByType: ChartSeries;
    backlogBurn: BacklogSeries;
  };
}

export function fetchReportSummary(days: number, projectId?: number): Promise<ReportData> {
  const q = new URLSearchParams();
  q.set('days', String(days));
  if (projectId != null) q.set('projectId', String(projectId));
  return request<ReportData>(`/api/reports/summary?${q.toString()}`);
}

/* ---- Manager panels (Reporting Phase B) ---- */

/** projectId omitted → "All projects" (team-aware scope). */
function reportQuery(days: number, projectId?: number): string {
  const q = new URLSearchParams();
  q.set('days', String(days));
  if (projectId != null) q.set('projectId', String(projectId));
  return q.toString();
}

export interface RetrievalAttribution {
  // Planner coverage over EXISTING files the planner edited/deleted. Creates are
  // excluded from the miss math (a new file can't be retrieved) and reported
  // separately.
  planner: {
    inCandidates: number; // retrieval surfaced the edited/deleted path
    missed: number; // planner edited/deleted a path retrieval never surfaced (true miss)
    creates: number; // new files — not retrievable, informational only
    coverageRate: number | null; // % of edited/deleted files that were in candidates
  };
  // Files a user added by hand (empty until plans are edited).
  manual: {
    found: number; // in_candidates = true  → retrieval found it, planner chose badly
    missed: number; // in_candidates = false → retrieval never found it
    topPaths: { filePath: string; count: number; exampleRunId: number }[];
  };
}

export function fetchRetrievalAttribution(days: number, projectId?: number): Promise<RetrievalAttribution> {
  return request<RetrievalAttribution>(`/api/reports/retrieval-attribution?${reportQuery(days, projectId)}`);
}

export interface PlanAcceptance {
  rate: number | null; // % accepted as-is (never edited), null when no eligible runs
  accepted: number;
  edited: number;
  rejected: number;
  total: number;
  priorRate: number | null;
  delta: number | null;
  sparkline: number[];
}

export function fetchPlanAcceptance(days: number, projectId?: number): Promise<PlanAcceptance> {
  return request<PlanAcceptance>(`/api/reports/plan-acceptance?${reportQuery(days, projectId)}`);
}

export interface CoherenceStats {
  passed: number;
  warnings: number;
  failed: number;
  total: number;
  rate: number | null; // % passed, null when no C# suggestions with a status
  priorRate: number | null;
  delta: number | null;
}

export function fetchCoherenceStats(days: number, projectId?: number): Promise<CoherenceStats> {
  return request<CoherenceStats>(`/api/reports/coherence?${reportQuery(days, projectId)}`);
}

export interface ConfidenceDistribution {
  histogram: { lo: number; hi: number; count: number }[];
  threshold: number | null; // single-project only; null under "All projects"
  total: number;
  belowThreshold: { approved: number; edited: number; rejected: number; pending: number };
}

export function fetchConfidenceDistribution(days: number, projectId?: number): Promise<ConfidenceDistribution> {
  return request<ConfidenceDistribution>(`/api/reports/confidence-distribution?${reportQuery(days, projectId)}`);
}

export interface AgentWin {
  agents: {
    name: string;
    runs: number;
    recommendedRate: number | null;
    dimensions: Record<string, number | null>;
  }[];
}

export function fetchAgentWin(days: number, projectId?: number): Promise<AgentWin> {
  return request<AgentWin>(`/api/reports/agent-win?${reportQuery(days, projectId)}`);
}

export interface Throughput {
  total: number;
  manual: number;
  scheduled: number;
  priorTotal: number;
  delta: number;
}

export function fetchThroughput(days: number, projectId?: number): Promise<Throughput> {
  return request<Throughput>(`/api/reports/throughput?${reportQuery(days, projectId)}`);
}

export interface TimeToPr {
  medianHours: number | null;
  priorMedianHours: number | null;
  delta: number | null;
  runsWithPr: number;
  trend: { label: string; median: number | null }[];
}

export function fetchTimeToPr(days: number, projectId?: number): Promise<TimeToPr> {
  return request<TimeToPr>(`/api/reports/time-to-pr?${reportQuery(days, projectId)}`);
}

export interface PlanningCost {
  avgCostUsd: number | null;
  priorAvgCostUsd: number | null;
  delta: number | null;
  avgInputTokens: number | null;
  avgOutputTokens: number | null;
  runsWithTokens: number;
  trend: { label: string; cost: number | null }[];
}

export function fetchPlanningCost(days: number, projectId?: number): Promise<PlanningCost> {
  return request<PlanningCost>(`/api/reports/planning-cost?${reportQuery(days, projectId)}`);
}

export interface SecurityPosture {
  /** Informational notes are not findings and are not counted (SEC-1). */
  severities: { critical: number; high: number; medium: number; low: number };
  /** New (introduced, or with no usable location), already in the file, and from scans before findings were placed. */
  byOrigin?: { new: number; existing: number; unlabelled: number };
  /** Runs Aegis DECIDED to block — not runs whose gate is currently blocked, so
   *  an override never makes a past block disappear from the report. */
  gateBlocked: number;
  total: number;
  scannedRuns: number;
  trend: { label: string; count: number | null }[];
  /** Blocks that were subsequently overridden (0034). Null for a viewer who does not administer every project in scope (TA-6). */
  overrides: number | null;
  /** overrides ÷ gateBlocked, as a percentage. Null when nothing was blocked, or not shown to this viewer. */
  overrideRate: number | null;
  /** Weekly override rate. `rate` is null in a week with no blocks — not 0%. Null when not shown to this viewer. */
  overrideTrend: { label: string; blocked: number; overrides: number; rate: number | null }[] | null;
  /** Reported beside the gate numbers, never added into them (0035). */
  baseline: {
    repositoriesScanned: number;
    criticalCount: number;
    highCount: number;
    open: number;
    acknowledged: number;
    pushed: number;
  };
}

export function fetchSecurityPosture(days: number, projectId?: number): Promise<SecurityPosture> {
  return request<SecurityPosture>(`/api/reports/security-posture?${reportQuery(days, projectId)}`);
}

/* ---- Baseline security scan (0035) ---- */

/**
 * A baseline scan of an existing codebase. There is no gate and no commit here,
 * so there is no approved/blocked state — `filesScanned` of `filesTotal` is the
 * coverage figure that replaces it.
 */
export interface BaselineScan {
  id: number;
  repositoryId: number;
  projectId: number | null;
  teamId: number | null;
  /** Display name of who started it (TA-8), never an id. */
  triggeredByName: string | null;
  status: 'queued' | 'scanning' | 'succeeded' | 'failed' | 'canceled';
  filesTotal: number;
  filesScanned: number;
  filesSkipped: number;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  batchId: string | null;
  /** Model the batch ran on. Null for scans predating the column. */
  model?: string | null;
  estimatedCostUsd: string | null;
  /** What it actually cost, recorded at collection (0050). numeric → string. */
  actualCostUsd: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** The folder it was limited to (0049). Null is the whole repository. */
  pathPrefix: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  createdAt: string;
}

export interface BaselineFinding {
  id: number;
  scanId: number;
  severity: SecuritySeverity;
  owasp: string;
  filePath: string;
  title: string;
  detail: string;
  lineRef: string | null;
  remediation: string;
  fingerprint: string;
  /** SD-2: the cited rule and the OWASP 2025 category; null on older scans. */
  ruleId?: string | null;
  owasp2025?: string | null;
  plmTicketKey: string | null;
  plmTicketUrl: string | null;
  status: 'open' | 'acknowledged' | 'pushed';
  /** Display name (TA-8), never an id. */
  acknowledgedByName: string | null;
  acknowledgedAt: string | null;
  acknowledgeReason: string | null;
  createdAt: string;
}

/** Shown to the admin before any spend begins. */
export interface BaselineEstimate {
  filesTotal: number;
  estimatedCostUsd: number;
  estimatedMinutes: number;
  source: 'graph' | 'tree';
  overCap: boolean;
  maxFiles: number;
  /** The folder the estimate was limited to (0049). */
  pathPrefix?: string | null;
}

export function fetchBaselineEstimate(
  repoId: number,
  /** Limit the estimate to this folder (0049). */
  pathPrefix?: string | null,
): Promise<BaselineEstimate> {
  const q = pathPrefix ? `?path=${encodeURIComponent(pathPrefix)}` : '';
  return request(`/api/repositories/${repoId}/baseline/estimate${q}`);
}

/**
 * The same estimate, for a repository that does not exist yet (0048).
 *
 * Needed because the connect-time choice offers a scan of the whole codebase
 * and that choice is only meaningful with a number beside it, but the estimate
 * above takes a repository id. The server runs the same pure pricing functions
 * for both, so the two figures cannot disagree.
 */
export function estimateRepositoryScan(data: {
  url: string;
  provider: 'github' | 'azure-repos';
  defaultBranch?: string;
}): Promise<BaselineEstimate & { treeFileCount: number }> {
  return request('/api/repositories/estimate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}


export function fetchBaselineScans(
  repoId: number,
): Promise<{
  scans: BaselineScan[];
  canScan: boolean;
  reason: string | null;
  /** Why a scan asked for at connect did not happen (0048). */
  setupError?: string | null;
}> {
  return request(`/api/repositories/${repoId}/baseline`);
}

/** `acknowledgedFileCount` is the count the admin approved; the API refuses a stale one. */
export function startBaselineScan(
  repoId: number,
  acknowledgedFileCount: number,
  /** Limit the scan to this folder (0049). Omitted means the whole repository. */
  pathPrefix?: string | null,
): Promise<{ scan: BaselineScan }> {
  return request(`/api/repositories/${repoId}/baseline`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ acknowledgedFileCount, ...(pathPrefix ? { pathPrefix } : {}) }),
  });
}

// --- Whole-repository code review (0051) ------------------------------------

export interface CodeReviewScan {
  id: number;
  repositoryId: number;
  projectId: number | null;
  status: 'queued' | 'scanning' | 'succeeded' | 'failed';
  filesTotal: number;
  filesReviewed: number;
  filesSkipped: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  pathPrefix: string | null;
  model: string | null;
  estimatedCostUsd: string | null;
  actualCostUsd: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  createdAt: string;
}

/**
 * Renamed from the obvious `ReviewFinding`, which is already taken by Veria's
 * per-run review (line ~570). Two interfaces of that name silently MERGE in
 * TypeScript rather than clashing, which is how this was caught: the compiler
 * reported mismatched modifiers on `severity`, not a duplicate name.
 */
export interface CodeReviewFinding {
  id: number;
  scanId: number;
  severity: 'high' | 'medium' | 'low';
  category: string;
  filePath: string;
  title: string;
  detail: string;
  lineRef: string | null;
  remediation: string;
  status: 'open' | 'acknowledged';
  /** Display name (TA-8), never an id. */
  acknowledgedByName: string | null;
  acknowledgedAt: string | null;
  acknowledgeReason: string | null;
}

export function fetchReviewEstimate(
  repoId: number,
  pathPrefix?: string | null,
): Promise<BaselineEstimate> {
  const q = pathPrefix ? `?path=${encodeURIComponent(pathPrefix)}` : '';
  return request(`/api/repositories/${repoId}/review/estimate${q}`);
}

export function startCodeReview(
  repoId: number,
  acknowledgedFileCount: number,
  pathPrefix?: string | null,
): Promise<{ scan: CodeReviewScan }> {
  return request(`/api/repositories/${repoId}/review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ acknowledgedFileCount, ...(pathPrefix ? { pathPrefix } : {}) }),
  });
}

export function fetchCodeReviews(
  repoId: number,
): Promise<{ scans: CodeReviewScan[]; canReview: boolean; reason: string | null }> {
  return request(`/api/repositories/${repoId}/review`);
}

export function fetchCodeReview(
  scanId: number,
): Promise<{ scan: CodeReviewScan; findings: CodeReviewFinding[]; canReview: boolean; reason: string | null }> {
  return request(`/api/review-scans/${scanId}`);
}

export function acknowledgeReviewFinding(
  findingId: number,
  reason: string,
): Promise<{ finding: CodeReviewFinding }> {
  return request(`/api/review-findings/${findingId}/acknowledge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
}

export function fetchBaselineScan(
  scanId: number,
): Promise<{ scan: BaselineScan; findings: BaselineFinding[]; canScan: boolean; reason: string | null }> {
  return request(`/api/baseline-scans/${scanId}`);
}

export function acknowledgeBaselineFinding(
  findingId: number,
  reason: string,
): Promise<{ finding: BaselineFinding }> {
  return request(`/api/baseline-findings/${findingId}/acknowledge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
}

/** Explicit selection only — a scan completing never creates a ticket. */
export function pushBaselineFindings(
  scanId: number,
  findingIds: number[],
): Promise<{ created: { findingId: number; ticketKey: string; ticketUrl: string }[]; requested: number }> {
  return request(`/api/baseline-scans/${scanId}/push`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ findingIds }),
  });
}

export interface BaselineScanReportRow {
  id: number;
  repositoryId: number;
  repositoryName: string;
  projectId: number | null;
  projectName: string | null;
  status: BaselineScan['status'];
  filesTotal: number;
  filesScanned: number;
  filesSkipped: number;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  /** Display name of who started it (TA-6), never an id. */
  triggeredBy: string | null;
  finishedAt: string | null;
  createdAt: string;
  triage: { open: number; acknowledged: number; pushed: number };
}

export function fetchBaselineScanReport(scope?: number, days?: number): Promise<{ items: BaselineScanReportRow[] }> {
  return request(`/api/reports/admin/baseline-scans${adminQuery(scope, days)}`);
}

/* ---- Executive summary (Reporting Phase C, admin only, MTD) ---- */

export interface ExecutiveSummary {
  activeProjects: { value: number; delta: number };
  runs: { value: number; delta: number };
  // Delivery Rate = commits produced / terminal runs (succeeded/failed/canceled).
  deliveryRate: { value: number | null; delta: number | null };
  findingsBlocked: { value: number; delta: number };
  /** Strictly a subset of findingsBlocked: those on blocks later overridden. */
  findingsOverridden: { value: number; delta: number };
  // Planning-stage only (generation-stage tokens uninstrumented).
  costPerRun: { valueUsd: number | null; delta: number | null };
  planAcceptanceTrend: { current: number | null; points: number[]; first: number | null; last: number | null };
}

export function fetchExecutiveSummary(scope?: number): Promise<ExecutiveSummary> {
  const p = new URLSearchParams();
  if (scope != null) p.set('scope', String(scope));
  const s = p.toString();
  return request<ExecutiveSummary>(`/api/reports/executive${s ? `?${s}` : ''}`);
}

/* ---- Audit log (admin only) ---- */

export interface AuditLogItem {
  id: number;
  teamId: number | null;
  /** Display name of who acted (TA-6), never a user id. */
  actor: string;
  action: string;
  entityType: string | null;
  entityId: number | null;
  metadata: Record<string, unknown> | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface AuditLogResponse {
  items: AuditLogItem[];
  hasMore: boolean;
  nextBefore: string | null;
  /** The workspace's members for the filter: an opaque key and a name, never an id (TA-6). */
  people: { key: string; name: string }[];
}

export function fetchAuditLog(params: {
  days?: number;
  action?: string;
  person?: string;
  before?: string;
  limit?: number;
  /** Only the rows about the caller's own personal projects (TA-8): what a member reads. */
  mine?: boolean;
}): Promise<AuditLogResponse> {
  const p = new URLSearchParams();
  if (params.days) p.set('days', String(params.days));
  if (params.action) p.set('action', params.action);
  if (params.person) p.set('person', params.person);
  if (params.before) p.set('before', params.before);
  if (params.limit) p.set('limit', String(params.limit));
  return request<AuditLogResponse>(`/api/audit${params.mine ? "/mine" : ""}?${p}`);
}

export function fetchAuditActions(): Promise<{ actions: string[] }> {
  return request<{ actions: string[] }>('/api/audit/actions');
}

/** Tamper-evidence check of the team's audit hash chain (governance item 7). */
export interface AuditIntegrity {
  ok: boolean;
  firstBrokenId: number | null;
  rowsChecked: number;
  checkedAt: string;
}

export function verifyAuditIntegrity(): Promise<AuditIntegrity> {
  return request<AuditIntegrity>('/api/audit/verify');
}

/* ---- Admin diagnostics (Reporting Phase A, admin only) ---- */

/** `scope` is a projectId, or omitted for all team projects. */
function adminQuery(scope?: number, days?: number): string {
  const p = new URLSearchParams();
  if (scope != null) p.set('scope', String(scope));
  if (days != null) p.set('days', String(days));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export interface ParkedRun {
  runId: number;
  projectId: number | null;
  projectName: string | null;
  workItemTitle: string | null;
  externalId: string | null;
  itemType: string | null;
  plmUrl: string | null;
  trigger: 'manual' | 'scheduled';
  triggerContext: string | null;
  createdAt: string;
}

export function fetchParkedRuns(scope?: number): Promise<{ items: ParkedRun[] }> {
  return request<{ items: ParkedRun[] }>(`/api/reports/admin/parked-runs${adminQuery(scope)}`);
}

export interface RepoHealth {
  repositoryId: number;
  name: string;
  provider: string;
  projectId: number | null;
  projectName: string | null;
  graphStatus: 'idle' | 'queued' | 'indexing' | 'succeeded' | 'failed' | 'stale';
  graphBuiltAt: string | null;
  graphNodeCount: number | null;
  graphAgeHours: number | null;
  graphFresh: boolean;
  needsReconfiguration: boolean;
  needsVerification: boolean;
  lastAegisScanAt: string | null;
}

export function fetchRepoHealth(scope?: number): Promise<{ items: RepoHealth[] }> {
  return request<{ items: RepoHealth[] }>(`/api/reports/admin/repo-health${adminQuery(scope)}`);
}

export interface AegisFailure {
  runId: number | null;
  projectId: number | null;
  projectName: string | null;
  criticalCount: number;
  highCount: number;
  filesScanned: number | null;
  filesTotal: number | null;
  unscannedFiles: string[];
  createdAt: string;
}

export function fetchAegisFailures(scope?: number, days?: number): Promise<{ items: AegisFailure[] }> {
  return request<{ items: AegisFailure[] }>(`/api/reports/admin/aegis-failures${adminQuery(scope, days)}`);
}

/** A cleared security gate, for the admin override log (0034). */
export interface AegisOverrideReportRow {
  id: number;
  runId: number;
  projectId: number | null;
  projectName: string | null;
  /** Display names (TA-6), never ids. */
  overriddenBy: string | null;
  triggeredBy: string | null;
  /** True when the same person triggered the run and cleared its gate. */
  sameActor: boolean | null;
  secondApproverRequired: boolean;
  reason: string;
  gateReason: string | null;
  criticalCount: number;
  highCount: number;
  unscannedCount: number;
  statusReposted: boolean;
  createdAt: string;
}

export function fetchAegisOverrides(
  scope?: number,
  days?: number,
): Promise<{ items: AegisOverrideReportRow[]; selfOverrides: number }> {
  return request(`/api/reports/admin/aegis-overrides${adminQuery(scope, days)}`);
}

export interface FailedStage {
  count: number;
  runIds: number[];
}

export interface FailedByStage {
  days: number;
  totalRuns: number;
  stages: {
    planning: FailedStage;
    commit: FailedStage;
    coherenceExcluded: FailedStage;
    aegisBlocked: FailedStage;
  };
}

export function fetchFailedByStage(scope?: number, days?: number): Promise<FailedByStage> {
  return request<FailedByStage>(`/api/reports/admin/failed-by-stage${adminQuery(scope, days)}`);
}

export interface ConfigAuditRepo {
  repositoryId: number;
  name: string;
  projectId: number | null;
  projectName: string | null;
}

export interface ConfigAudit {
  staleGraphs: ConfigAuditRepo[];
  unverifiedRepos: ConfigAuditRepo[];
  needsReconfigRepos: ConfigAuditRepo[];
  projectsWithoutRepo: { projectId: number; name: string }[];
}

export function fetchConfigAudit(scope?: number): Promise<ConfigAudit> {
  return request<ConfigAudit>(`/api/reports/admin/config-audit${adminQuery(scope)}`);
}

export interface AccessChange {
  id: number;
  /** Display name of who acted (TA-6), never a user id. */
  actor: string | null;
  action: string;
  entityType: string | null;
  entityId: number | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export function fetchAccessChanges(days?: number): Promise<{ items: AccessChange[] }> {
  return request<{ items: AccessChange[] }>(`/api/reports/admin/access-changes${adminQuery(undefined, days)}`);
}

export function auditLogCsvUrl(days: number, mine = false): string {
  return `/api/audit${mine ? "/mine" : ""}/export.csv?days=${days}`;
}

/* ---- Teams / multi-tenancy (Phase 1) ---- */

export interface TeamInfo {
  id: number;
  name: string;
  slug: string | null;
  plan: string;
  /** Per-team audit retention override (governance item 5). null = plan default. */
  auditRetentionDays: number | null;
  /** The workspace's edition (ED-1), set only by Kandryn. Read through lib/workspaceView.ts. */
  edition?: string;
  createdAt: string;
}

export interface TeamMe {
  team: TeamInfo | null;
  role?: 'admin' | 'member';
  memberCount?: number;
  /** The retention actually applied: override, else plan default. */
  effectiveAuditRetentionDays?: number;
  /** Every workspace the caller belongs to (TA-8), for the switcher. */
  workspaces?: WorkspaceChoice[];
}

export interface WorkspaceChoice {
  id: number;
  name: string;
  role: 'admin' | 'member';
  active: boolean;
  /** The workspace's edition (ED-1), set only by Kandryn. */
  edition?: string;
}

/** Make another of the caller's own workspaces the active one (TA-8). Stored on the server. */
export function switchWorkspace(teamId: number): Promise<{ ok: true; teamId: number }> {
  return request('/api/teams/switch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ teamId }),
  });
}

/** Move a personal project into a workspace (TA-8). Its creator, as an admin there. */
export function moveProjectToWorkspace(projectId: number, teamId: number): Promise<{ ok: true; teamId: number }> {
  return request(`/api/projects/${projectId}/move-to-workspace`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ teamId }),
  });
}

export function fetchMyTeam(): Promise<TeamMe> {
  return request<TeamMe>('/api/teams/me');
}

export function updateTeamSettings(
  teamId: number,
  data: { auditRetentionDays: number | null },
): Promise<{ team: TeamInfo; effectiveAuditRetentionDays: number }> {
  return request(`/api/teams/${teamId}/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export function bootstrapTeam(name?: string): Promise<{ team: TeamInfo }> {
  return request<{ team: TeamInfo }>('/api/teams/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(name ? { name } : {}),
  });
}

export type InviteStatus = 'pending' | 'accepted' | 'expired';

/** Accept by the emailed token, or by the id of a pending invite for this account. */
export function acceptTeamInvite(
  ref: { token: string } | { inviteId: number },
): Promise<{ teamId: number; role: string; teamName: string }> {
  return request('/api/invites/accept', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(ref),
  });
}

/** What the accept page may show for a token. Never the token or the invited email. */
export interface InviteLookup {
  teamName: string;
  role: 'admin' | 'member';
  status: InviteStatus;
  /** Whether the invite was sent to one of this account's verified addresses. */
  emailMatches: boolean;
  emailVerified: boolean;
}

/** POST, so the token travels in the body and never in a URL. */
export function lookupTeamInvite(token: string): Promise<InviteLookup> {
  return request('/api/invites/lookup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
}

/**
 * The invite landing page's one read, made signed out: the workspace name of
 * an open invite, or a 404 for a link that is unknown, used or expired. The
 * status is returned rather than thrown, because the page reads 404 as a
 * state, not an error.
 */
export async function previewTeamInvite(token: string): Promise<{ status: number; teamName?: string }> {
  const res = await fetch('/api/invites/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  if (!res.ok) return { status: res.status };
  const body = (await res.json().catch(() => null)) as { teamName?: unknown } | null;
  return { status: res.status, teamName: typeof body?.teamName === 'string' ? body.teamName : undefined };
}

export interface PendingInvite {
  id: number;
  teamName: string;
  role: 'admin' | 'member';
  expiresAt: string;
}

export function fetchPendingInvites(): Promise<{ invites: PendingInvite[] }> {
  return request('/api/invites/pending');
}

/** The answer to creating or resending an invite. `failure` is set when the email did not go out. */
export interface InviteSendResult {
  invite: TeamInviteRow;
  emailSent: boolean;
  failure: { sentence: string; action: string } | null;
}

export function createTeamInvite(
  teamId: number,
  email: string,
  role: 'admin' | 'member',
): Promise<InviteSendResult> {
  return request(`/api/teams/${teamId}/invites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, role }),
  });
}

export interface TeamMemberRow {
  id: number;
  /** The handle the change and remove calls take. Never shown. */
  userId: string;
  role: 'admin' | 'member';
  joinedAt: string;
  displayName: string;
  isYou: boolean;
  /** The workspace's only admin: cannot be removed or made a member. */
  lastAdmin: boolean;
  capabilities?: { changeRole?: boolean; remove?: boolean };
}

export interface TeamInviteRow {
  id: number;
  email: string;
  role: 'admin' | 'member';
  expiresAt: string;
  acceptedAt: string | null;
  status: InviteStatus;
}

export interface TeamIntegrationRow {
  key: string;
  setAt: string;
  masked: string;
  /** Present for non-secret preference keys (e.g. AEGIS_JIRA_ISSUE_TYPE). */
  value?: string | null;
}

export function fetchTeamMembers(teamId: number): Promise<TeamMemberRow[]> {
  return request<TeamMemberRow[]>(`/api/teams/${teamId}/members`);
}

export function fetchInvites(teamId: number): Promise<TeamInviteRow[]> {
  return request<TeamInviteRow[]>(`/api/teams/${teamId}/invites`);
}

export function resendInvite(teamId: number, inviteId: number): Promise<InviteSendResult> {
  return request(`/api/teams/${teamId}/invites/${inviteId}/resend`, { method: 'POST' });
}

/** The accept link, for an admin to send themselves. Audited on the server. */
export function fetchInviteLink(teamId: number, inviteId: number): Promise<{ url: string }> {
  return request(`/api/teams/${teamId}/invites/${inviteId}/link`, { method: 'POST' });
}

export function cancelInvite(teamId: number, inviteId: number): Promise<void> {
  return request(`/api/teams/${teamId}/invites/${inviteId}`, { method: 'DELETE' });
}

export function removeTeamMember(teamId: number, userId: string): Promise<void> {
  return request(`/api/teams/${teamId}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' });
}

export function updateMemberRole(
  teamId: number,
  userId: string,
  role: 'admin' | 'member',
): Promise<{ userId: string; role: string }> {
  return request(`/api/teams/${teamId}/members/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role }),
  });
}

/** One connection a workspace can hold, for its admins (TA-3). Yes/no and counts, never a value. */
export interface WorkspaceConnection {
  connection: 'anthropic' | 'openai' | 'github' | 'azure_repos' | 'jira' | 'azure_devops' | 'confluence' | 'notion';
  kind: 'model' | 'repository' | 'tracker' | 'documentation';
  label: string;
  present: boolean;
  providedByKandryn: boolean;
  neededBy: number | null;
  canMoveOwn: boolean;
}

export function fetchWorkspaceConnections(teamId: number): Promise<{ connections: WorkspaceConnection[] }> {
  return request(`/api/teams/${teamId}/connections`);
}

/** Copy the admin's own connection into the workspace, on the server. Nothing secret is sent or returned. */
export function moveConnectionToWorkspace(
  teamId: number,
  connection: WorkspaceConnection['connection'],
): Promise<{ connections: WorkspaceConnection[] }> {
  return request(`/api/teams/${teamId}/connections/${connection}/move`, { method: 'POST' });
}

export function fetchTeamIntegrations(teamId: number): Promise<TeamIntegrationRow[]> {
  return request<TeamIntegrationRow[]>(`/api/teams/${teamId}/integrations`);
}

export function setTeamIntegration(
  teamId: number,
  key: string,
  value: string,
): Promise<{ key: string; setAt: string }> {
  return request(`/api/teams/${teamId}/integrations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, value }),
  });
}

// ---------------------------------------------------------------------------
// Sequence Guard (0038)
// ---------------------------------------------------------------------------

export type SequenceVerdict = 'clear' | 'caution' | 'warning';
export type SequencePolicy = 'off' | 'warn' | 'admin_override_only';

export interface SequenceFinding {
  id: string;
  type: string;
  severity: 'caution' | 'warning';
  summary: string;
  source: 'tracker' | 'kandryn' | 'inferred';
  confidence: 'high' | 'medium' | 'low';
  evidence: { itemKeys?: string[]; runIds?: number[]; prUrls?: string[]; files?: string[] };
}

export interface SequenceCheck {
  checkId: number;
  workItemId: number;
  itemKey: string;
  itemTitle: string;
  verdict: SequenceVerdict;
  findings: SequenceFinding[];
  suggestedFirst: { itemKey: string; itemId: number; reason: string }[];
  policy: SequencePolicy;
  canOverride: boolean;
  expiresAt: string;
}

export interface ImpactRisk {
  title: string;
  severity: 'low' | 'medium' | 'high';
  likelihood: 'unlikely' | 'possible' | 'likely';
  explanation: string;
  factRefs: string[];
  mitigation: string;
}

export interface ImpactAnalysis {
  summary: string;
  risks: ImpactRisk[];
  affectedItems: string[];
  affectedFiles: string[];
  alternative: string;
  source: 'ai' | 'deterministic';
  model?: string;
}

export interface SequenceOverrideRow {
  id: number;
  /** Display name of who decided (TA-6), never a user id. */
  actor: string;
  userRole: string;
  workItemKey: string;
  workItemTitle: string;
  verdictAtDecision: string;
  findingsAcknowledged: SequenceFinding[];
  impactShown: ImpactAnalysis;
  impactSource: 'ai' | 'deterministic';
  impactModel: string | null;
  reasonCategory: string;
  reasonText: string | null;
  policySnapshot: Record<string, unknown>;
  runId: number | null;
  scheduledAt: string | null;
  ipAddress: string | null;
  recordHash: string;
  createdAt: string;
  outcomes?: Array<{ id: number; metadata: Record<string, unknown> | null; createdAt: string }>;
}

export interface RunOrderItem {
  itemId: number;
  itemKey: string;
  title: string;
  status: string;
  wave: number | null;
  waitsOn: string[];
}

/** The block the run request carries when the user chooses to go ahead anyway. */
export interface SequenceOverrideInput {
  checkId: number;
  decision: 'override';
  reasonCategory: string;
  reasonText?: string;
  acknowledgedFindingIds: string[];
  acknowledgedImpact: true;
}

export const SEQUENCE_CHECK_REQUIRED = 'SEQUENCE_CHECK_REQUIRED';
export const OVERRIDE_NOT_PERMITTED = 'OVERRIDE_NOT_PERMITTED';
export const SEQUENCE_STALE = 'SEQUENCE_STALE';

/**
 * Pull the run-order refusal out of an ApiError, if that is what it is.
 *
 * The server attaches a freshly computed check to every refusal, so the dialog
 * can re-render against the real current state rather than whatever it was
 * showing. Returns null for any other error.
 */
export function sequenceRefusal(err: unknown): { code: string; message: string; check: SequenceCheck } | null {
  if (!(err instanceof ApiError)) return null;
  const body = err.body as { code?: string; error?: string; check?: SequenceCheck } | undefined;
  if (!body?.code || !body.check) return null;
  if (![SEQUENCE_CHECK_REQUIRED, OVERRIDE_NOT_PERMITTED, SEQUENCE_STALE, 'REASON_REQUIRED', 'IMPACT_NOT_ACKNOWLEDGED'].includes(body.code)) {
    return null;
  }
  return { code: body.code, message: body.error ?? 'This work item may need other work first.', check: body.check };
}

export function checkSequence(workItemId: number): Promise<SequenceCheck> {
  return request<SequenceCheck>(`/api/work-items/${workItemId}/sequence-check`, { method: 'POST' });
}

export function fetchImpact(workItemId: number, checkId: number): Promise<ImpactAnalysis> {
  return request<ImpactAnalysis>(`/api/work-items/${workItemId}/sequence-check/${checkId}/impact`, {
    method: 'POST',
  });
}

/** Fire-and-forget trail for the non-override paths. Never worth failing on. */
export function postSequenceEvent(
  workItemId: number,
  checkId: number,
  event: 'heeded' | 'canceled',
): Promise<void> {
  return request<void>(`/api/work-items/${workItemId}/sequence-check/${checkId}/event`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event }),
  }).catch(() => undefined);
}

export function fetchRunOrder(projectId: number): Promise<{ items: RunOrderItem[]; cycleCount: number }> {
  return request(`/api/projects/${projectId}/run-order`);
}

export function fetchSequencePolicy(): Promise<{ policy: SequencePolicy; isDefault: boolean }> {
  return request('/api/team/sequence-policy');
}

export function updateSequencePolicy(policy: SequencePolicy): Promise<{ policy: SequencePolicy }> {
  return request('/api/team/sequence-policy', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ policy }),
  });
}

export function fetchSequenceOverrides(params: { days?: number; person?: string } = {}): Promise<SequenceOverrideRow[]> {
  const q = new URLSearchParams();
  if (params.days) q.set('days', String(params.days));
  if (params.person) q.set('person', params.person);
  const qs = q.toString();
  return request(`/api/sequence-overrides${qs ? `?${qs}` : ''}`);
}

export function fetchSequenceOverride(id: number): Promise<SequenceOverrideRow> {
  return request(`/api/sequence-overrides/${id}`);
}

export const sequenceOverridesCsvUrl = (days: number): string =>
  `/api/sequence-overrides/export.csv?days=${days}`;

// --- Project knowledge (0041) ----------------------------------------------
// Reference documents a run can draw on as background. Uploads go straight to
// storage via a signed URL because the API function caps a request body at
// 4.5 MB, well under the 15 MB a real architecture PDF can be.

export type KnowledgeDocType = 'architecture' | 'requirements' | 'design' | 'other';

export interface KnowledgeSource {
  id: number;
  title: string;
  docType: KnowledgeDocType;
  fileName: string;
  sizeBytes: number;
  chunkCount: number;
  createdAt: string;
  status: 'pending' | 'parsing' | 'ready' | 'failed';
  error: string | null;
}

export interface KnowledgeList {
  /** False when the deploy has no storage configured — the page says so. */
  storageConfigured: boolean;
  canUpload: boolean;
  sources: KnowledgeSource[];
}

export function fetchKnowledge(projectId: number): Promise<KnowledgeList> {
  return request<KnowledgeList>(`/api/projects/${projectId}/knowledge`);
}

export function requestKnowledgeUpload(
  projectId: number,
  body: {
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    docType: KnowledgeDocType;
    title?: string;
    /** Replace this document once the new file is indexed. */
    replaceSourceId?: number;
  },
): Promise<{ sourceId: number; uploadUrl: string; expiresIn: number }> {
  return request(`/api/projects/${projectId}/knowledge/uploads`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function completeKnowledgeUpload(
  projectId: number,
  sourceId: number,
  replaceSourceId?: number,
): Promise<{ id: number; status: string; chunkCount: number; error: string | null }> {
  return request(`/api/projects/${projectId}/knowledge/uploads/${sourceId}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(replaceSourceId != null ? { replaceSourceId } : {}),
  });
}

export function updateKnowledgeSource(
  projectId: number,
  sourceId: number,
  body: { title?: string; docType?: KnowledgeDocType },
): Promise<KnowledgeSource> {
  return request(`/api/projects/${projectId}/knowledge/${sourceId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function deleteKnowledgeSource(projectId: number, sourceId: number): Promise<void> {
  const res = await fetch(`/api/projects/${projectId}/knowledge/${sourceId}`, { method: 'DELETE' });
  if (!res.ok) throw new ApiError(`HTTP ${res.status}`, res.status);
}

/**
 * PUT the file to the signed storage URL. Not an /api call — no JSON body.
 *
 * XMLHttpRequest rather than fetch: `upload.onprogress` is the only way to
 * get real byte progress in every browser we target. fetch can stream a
 * request body, but only over HTTP/2 with a duplex option that Safari does
 * not implement, so a progress bar built on it would be a fake one.
 */
export function putToSignedUrl(
  uploadUrl: string,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new ApiError('The file could not be uploaded to storage.', xhr.status));
    xhr.onerror = () => reject(new ApiError('The file could not be uploaded to storage.', 0));
    xhr.onabort = () => reject(new ApiError('The upload was cancelled.', 0));
    xhr.send(file);
  });
}

// --- UI style profile (0042) ------------------------------------------------
// How the project's interface is already styled, read from the repository by
// static parsing. Values only — no file contents ever cross this boundary.

export interface UiStyleToken {
  name: string;
  value: string;
  scope?: string;
  source: { file: string; line: number };
}

export interface UiStyleComponentRow {
  name: string;
  path: string;
  group: 'primitive' | 'composed';
  importPath: string;
  usedBy: number | null;
  hasVariants?: boolean;
}

export interface UiStyleProfileView {
  status: 'none' | 'pending' | 'extracting' | 'ready' | 'not_applicable' | 'failed';
  canEdit: boolean;
  stale?: boolean;
  enabled?: boolean;
  revision?: number;
  uiRoot?: string | null;
  uiRootOptions?: string[];
  sourceRef?: string | null;
  framework?: {
    ui: string | null;
    uiVersion?: string | null;
    styling: Array<{ name: string; version?: string | null }>;
    componentLib?: string | null;
  } | null;
  tokens?: {
    colors: UiStyleToken[];
    typography: UiStyleToken[];
    radius: UiStyleToken[];
    spacing: UiStyleToken[];
    shadows: UiStyleToken[];
    other: UiStyleToken[];
  } | null;
  components?: UiStyleComponentRow[] | null;
  conventions?: {
    classHelper?: { name: string; importPath: string } | null;
    iconLibrary?: string | null;
    primitives?: string[];
    fileNaming?: string | null;
    colocatedStyles?: boolean;
    theming?: string | null;
    layoutShell?: string | null;
  } | null;
  exemplars?: Array<{ path: string; sha: string }> | null;
  warnings?: string[];
  error?: string | null;
  extractedAt?: string | null;
}

export function fetchUiStyle(projectId: number): Promise<UiStyleProfileView> {
  return request<UiStyleProfileView>(`/api/projects/${projectId}/ui-style`);
}

export function extractUiStyle(projectId: number): Promise<UiStyleProfileView> {
  return request<UiStyleProfileView>(`/api/projects/${projectId}/ui-style/extract`, { method: 'POST' });
}

export function updateUiStyle(
  projectId: number,
  body: { enabled?: boolean; uiRoot?: string },
): Promise<UiStyleProfileView> {
  return request<UiStyleProfileView>(`/api/projects/${projectId}/ui-style`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// --- Jira account linking (0043) -------------------------------------------
// The code is always typed by the person. Nothing here ever reads one from a
// URL, and `completeJiraLink` is the only function that sends one.

export interface JiraLinkListResponse {
  links: Array<{ id: number; siteUrl: string | null; linkedAt: string }>;
}

export function fetchJiraLinks(): Promise<JiraLinkListResponse> {
  return request<JiraLinkListResponse>('/api/integrations/jira/links');
}

export function completeJiraLink(code: string): Promise<{ ok: true; siteUrl: string | null }> {
  return request<{ ok: true; siteUrl: string | null }>('/api/integrations/jira/link/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
}

export function revokeJiraLink(id: number): Promise<void> {
  return request<void>(`/api/integrations/jira/links/${id}`, { method: 'DELETE' });
}

// ---------------------------------------------------------------------------
// Dependencies (SD-1b inventory, SD-1c matching). Advisory text is untrusted:
// draw it as plain text only. `link` is built by the server from the advisory
// id against a fixed host list.

export type DependencyMatchState = 'affected' | 'possibly_affected' | 'not_comparable';

export interface DependencyInventorySummary {
  repositoryId: number;
  status: 'none' | 'reading' | 'ready' | 'partial' | 'failed' | 'not_applicable';
  /** Set with status not_applicable (M-1): why there is nothing to check. */
  notApplicable?: FailureCopy;
  requested: boolean;
  snapshotId: number | null;
  commit: string | null;
  readAt: string | null;
  failure: FailureCopy | null;
  counts: Array<{ ecosystem: string; total: number; exact: number; direct: number }>;
  manifests: Array<{ path: string; kind: string; ecosystem: string | null; parsed: string; entries: number; reason: string | null }>;
  matches?: { affected: number; possiblyAffected: number; exploited: number; malicious: number } | null;
  canReadAgain?: boolean;
}

export interface DependencyFinding {
  package: string;
  ecosystem: string;
  version: string;
  versionExact: boolean;
  state: DependencyMatchState;
  advisoryId: string;
  link: string | null;
  summary: string | null;
  severity: string | null;
  fixedVersion: string | null;
  exploited: boolean;
  epss: number | null;
  malicious: boolean;
  direct: boolean | null;
  file: string;
}

export interface DependencyLifecycleResult {
  kind: 'runtime' | 'framework';
  name: string;
  version: string;
  source: string;
  product: string | null;
  cycle: string | null;
  eolDate: string | null;
  state: 'past' | 'soon' | 'supported' | 'not_compared' | 'not_checked';
}

export interface DependencyDataAge {
  source: string;
  label: string;
  lastSuccessAt: string | null;
  ageDays: number | null;
}

export interface DependencyFindingsResult {
  inventory: DependencyInventorySummary;
  matched: {
    snapshotId: number;
    readAt: string;
    commit: string | null;
    status: 'ready' | 'partial';
    unreadFiles: number;
    matchedAt: string | null;
    state: 'not_matched' | 'matched' | 'failed';
    failure: (FailureCopy & { reference: string }) | null;
  } | null;
  matching: boolean;
  totals: {
    packages: number;
    affected: number;
    possiblyAffected: number;
    notComparable: number;
    exploited: number;
    malicious: number;
    pastEndOfLife: number;
    endingSoon: number;
    notCheckedPackages: number;
    notCheckedFiles: number;
  };
  findings: DependencyFinding[];
  findingsNotShown: number;
  ecosystems: Array<{ ecosystem: string; label: string; packages: number; checked: boolean }>;
  notCheckedFiles: Array<{ path: string; kind: string }>;
  lifecycle: DependencyLifecycleResult[];
  data: { refreshedAt: string | null; stale: DependencyDataAge[]; neverLoaded: DependencyDataAge[] };
  canReadAgain: boolean;
}

export function fetchDependencySummary(repoId: number): Promise<DependencyInventorySummary> {
  return request(`/api/repositories/${repoId}/dependencies`);
}

export function fetchDependencyFindings(repoId: number): Promise<DependencyFindingsResult> {
  return request(`/api/repositories/${repoId}/dependencies/findings`);
}

export function requestDependencyRead(repoId: number): Promise<{ status: 'queued' }> {
  return request(`/api/repositories/${repoId}/dependencies/read`, { method: 'POST' });
}

/* ------------------------------------------------------ the routine index (M-2a) */

export type CodeIndexState = 'not_built' | 'building' | 'built' | 'partial' | 'failed';

export interface CodeIndexSummary {
  applicable: true;
  state: CodeIndexState;
  active: { done: number; total: number | null } | null;
  index: {
    routines: number;
    packages: number;
    sourceRef: string;
    builtAt: string;
    doNotModify: number;
    compiled: number;
    unresolved: number;
    failedFiles: number;
  } | null;
  failure: { code: string; sentence: string; action: string; reference: string | null } | null;
  canRebuild: boolean;
}

export type CodeIndexView = CodeIndexSummary | { applicable: false; canRebuild: false };

export function fetchCodeIndex(repoId: number): Promise<CodeIndexView> {
  return request(`/api/repositories/${repoId}/code-index`);
}

export function requestCodeIndexRebuild(repoId: number): Promise<{ status: 'queued' }> {
  return request(`/api/repositories/${repoId}/code-index/rebuild`, { method: 'POST' });
}

/* ------------------------------------------------------ owned VistA packages (M-2c) */

export interface OwnedPackages {
  packages: string[];
  prefixes: string[];
}

/** How M changes in the project are released (M-3a). Null fields are not set. */
export interface VistaRelease {
  packageVersion: string | null;
  patchId: string | null;
  siteProgrammer: string | null;
  testNaming: 'namespaced' | 'zz';
}

export type VistaSettings =
  | { applicable: false }
  | { applicable: true; owned: OwnedPackages | null; release?: VistaRelease | null; knownPackages?: string[]; canEdit: boolean };

export function fetchVistaSettings(projectId: number): Promise<VistaSettings> {
  return request(`/api/projects/${projectId}/vista-settings`);
}

export function saveVistaSettings(projectId: number, owned: OwnedPackages | null): Promise<VistaSettings> {
  return request(`/api/projects/${projectId}/vista-settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ owned }),
  });
}

export function saveVistaRelease(projectId: number, release: VistaRelease | null): Promise<VistaSettings> {
  return request(`/api/projects/${projectId}/vista-settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ release }),
  });
}

/* ------------------------------------------------------ the secrets check (SD-2) */

export type SecretKind =
  | 'private_key'
  | 'cloud_access_key'
  | 'source_host_token'
  | 'payment_key'
  | 'messaging_key'
  | 'connection_string';

/** File, line and kind only: the matched text is never sent. */
export interface SecretResult {
  kind: 'secret';
  secretKind: SecretKind;
  filePath: string;
  line: number;
}

export type RunSecrets =
  | { status: 'not_committed' }
  | {
      status: 'checked';
      results: SecretResult[];
      filesChecked: number;
      notChecked: Array<{ filePath: string; reason: 'env_file' | 'never_read' | 'no_diff' }>;
    }
  | { status: 'failed'; failure: { code: string; sentence: string; action: string }; reference: string };

export function fetchRunSecrets(runId: number): Promise<RunSecrets> {
  return request<RunSecrets>(`/api/runs/${runId}/secrets`);
}
