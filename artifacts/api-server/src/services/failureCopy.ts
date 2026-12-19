/**
 * What a reviewer is told when an agent, or a whole run, failed.
 *
 * Pure: no database, no logger, no network. It maps a failure to a fixed
 * `{ code, sentence, action }` and nothing else. The sentence and the action
 * are constants chosen by code, so no part of the input (a provider's reply, a
 * SQL statement, an internal user id, a key fragment an SDK quoted back) can
 * reach the screen through them. The raw message belongs in the server log,
 * with the run id, and nowhere else.
 *
 * Matching is on error SHAPE first (an SDK's HTTP status, a pg SQLSTATE, a
 * Zod or JSON parse error) and on message text second, because rows written
 * before the code was stored only have text.
 */

import type { ApplyReason } from "../../../../shared/types/codeSuggestion.js";
import type { AegisScanResult } from "../../../../shared/types/aegisResult.js";
import { normalizeAegisScan } from "../../../../shared/types/aegisCounts.js";
import { sanitizeFailureDetail, type FailureDetail, type ParseKind } from "./failureDetail.js";

export type FailureCode =
  // Agent-level (one agent produced nothing, or its change did not apply).
  | "no_credentials"
  | "invalid_credentials"
  | "out_of_credit"
  | "rate_limited"
  | "timed_out"
  | "output_too_large"
  | "input_too_large"
  | "format_error"
  | "did_not_apply"
  | "provider_error"
  | "model_unavailable"
  | "model_no_access"
  | "database_error"
  | "declined"
  // Run-level (the whole run stopped).
  | "no_agent_output"
  | "work_item_missing"
  | "no_repository"
  | "repo_unconfigured"
  | "repo_unreadable"
  | "git_no_credentials"
  | "git_auth"
  | "stale_branch"
  | "run_timed_out"
  | "never_started"
  | "item_closed"
  // Screen mockup (a drawing a reviewer asked for, never part of a run).
  | "mockup_rejected"
  | "mockup_unreadable"
  | "mockup_too_large"
  | "mockup_timed_out"
  | "mockup_failed"
  | "mockup_not_applicable"
  | "mockup_no_source"
  | "mockup_declined"
  | "mockup_empty"
  // Behavior table (a table a reviewer asked for, never part of a run).
  | "behavior_not_applicable"
  | "behavior_no_kind"
  | "behavior_no_source"
  | "behavior_no_rows"
  | "behavior_unreadable"
  | "behavior_too_large"
  | "behavior_timed_out"
  | "behavior_failed"
  | "behavior_declined"
  // Scan again on a security gate (SEC-1 follow-up): refused, never a failure of a run.
  | "scan_again_overridden"
  | "scan_again_blocked"
  // The local vulnerability data (SD-1a): a source never loaded, or older than its limit.
  | "security_data_unavailable"
  | "security_data_stale"
  // Workspace invitations (a person joining, an admin sending): never part of a run.
  | "invite_not_found"
  | "invite_used"
  | "invite_expired"
  | "invite_email_unverified"
  | "invite_email_mismatch"
  | "invite_already_member"
  | "invite_check_failed"
  | "invite_unavailable"
  | "invite_email_failed"
  // Saving a credential on a deployment that cannot encrypt it.
  | "credentials_unprotected"
  // A connection a project needs is not set up (TA-3). A shared project uses
  // its workspace's connection and nothing else; the _admin variant is what
  // an admin of that workspace is told, the plain one what everyone else is.
  | "workspace_model_missing"
  | "workspace_model_missing_admin"
  | "workspace_repository_missing"
  | "workspace_repository_missing_admin"
  | "workspace_tracker_missing"
  | "workspace_tracker_missing_admin"
  | "workspace_documentation_missing"
  | "workspace_documentation_missing_admin"
  | "personal_connection_missing"
  // Moving an admin's own connection to the workspace (TA-3).
  | "connection_move_nothing"
  | "connection_move_exists"
  // A workspace or project setting a member tried to change (TA-3).
  | "admin_only"
  // Two people on one run or one item (TA-5).
  | "run_active"
  | "action_busy"
  | "cancel_not_allowed"
  | "already_committed"
  | "run_not_ready"
  // A commit refused because a file it edits changed after the run read it.
  | "commit_file_changed"
  // A commit refused because a file it creates now exists.
  | "commit_create_exists"
  // A commit refused because the default branch moved while it was prepared.
  | "commit_head_moved"
  // M-0: a commit or an upload refused because the file is never read.
  | "commit_never_read"
  | "knowledge_never_read"
  // A scheduled run held at dispatch, and a decided run nobody started.
  | "held_item_busy"
  | "held_starter_left"
  | "decision_never_started"
  // Deleting a project and managing members (TA-7).
  | "project_name_mismatch"
  | "project_run_in_flight"
  | "project_documents_storage"
  | "project_documents_not_removed"
  | "last_admin"
  | "member_not_found"
  // TA-8: deleting, personal projects, legacy flow, workspace switcher.
  | "project_deleting"
  | "project_delete_in_progress"
  | "project_move_not_allowed"
  | "project_move_already_shared"
  | "project_move_missing_connection"
  | "project_move_duplicate"
  | "legacy_task_flow_retired"
  | "workspace_not_member"
  // The global error handler's answer to anything unexpected.
  | "server_error"
  | "request_failed"
  // The dependency inventory (SD-1b): why a snapshot is failed or partial as a whole.
  | "dependency_read_failed"
  // The same, for someone who cannot ask for a fresh read (SD-2).
  | "dependency_read_failed_member"
  | "dependency_tree_unreadable"
  | "dependency_tree_unreadable_member"
  | "dependency_tree_truncated"
  | "dependency_read_interrupted"
  | "dependency_repository_no_url"
  | "dependency_repository_no_url_member"
  // Matching an inventory against the vulnerability data (SD-1c).
  | "dependency_match_failed"
  // The pattern check for secrets in added lines (SD-2).
  | "secret_check_failed"
  // The repository index (graphify). Stored in repositories.graph_error as a
  // code, never as text from the indexing service or its extractor (M-0).
  | "graph_clone_failed"
  | "graph_extract_failed"
  | "graph_extract_timeout"
  | "graph_index_failed"
  | "graph_no_url"
  | "graph_not_configured"
  | "graph_handoff_refused"
  | "graph_handoff_unreachable"
  // M (MUMPS) repositories (M-1): model work refused until M generation is on.
  | "m_not_enabled"
  | "m_generation_unavailable"
  // M generation is on for the project, but this step is not offered for M (M-3a).
  | "m_action_unavailable"
  // A routine M generation may not change, and why (M-3a).
  | "m_routine_compiled"
  | "m_routine_do_not_modify"
  | "m_build_piece_changed"
  | "m_line2_moved"
  | "m_new_routine_exists"
  | "m_new_routine_not_owned"
  | "m_new_routine_name"
  | "m_new_routine_settings"
  // Refused at apply time from the routine reader's output (M-3c).
  | "m_code_above_first_entry"
  | "m_label_duplicate"
  | "m_routine_not_in_plan"
  // An M run (M-3c): no plan, a decline, an unscored candidate, the routine index.
  | "m_plan_failed"
  | "m_declined"
  | "m_not_scored"
  // Ranking (M-3e): a change whose changed lines could not all be shown to the scorer is never scored.
  | "rank_change_not_shown"
  | "m_index_building"
  | "m_index_failed"
  | "m_index_partial"
  | "vista_release_invalid"
  // The M standards checks (M-4) could not run on a routine. Advice only.
  | "m_check_not_run"
  // Which packages an M run touches (M-3d). Information only.
  | "m_packages_unknown"
  | "m_package_outside_plan"
  // The M routine index (M-2a). Stored in code_index_builds.error_code.
  | "code_index_failed"
  | "code_index_tree_unreadable"
  | "code_index_tree_truncated"
  | "code_index_no_files_read"
  | "code_index_not_enabled"
  | "code_index_not_applicable"
  // Owned VistA packages, a project setting (M-2c).
  | "vista_settings_not_applicable"
  | "vista_owned_invalid"
  // An M repository is indexed by the routine index, never sent to the indexing service.
  | "graph_not_for_m"
  // An M repository has no package manifest, so the dependency check does not apply.
  | "dependency_m_no_manifest"
  // A run whose agents saw no file from the repository (M-1). Recorded, never a failure.
  | "no_repository_files_read"
  | "unknown";

export interface FailureCopy {
  code: FailureCode;
  sentence: string;
  action: string;
}

const RERUN = "Re-run this item.";

export const FAILURE_COPY: Record<FailureCode, { sentence: string; action: string }> = {
  no_credentials: {
    sentence: "No agent key is available for this run.",
    action: "Ask a workspace admin to add an agent key in Settings.",
  },
  invalid_credentials: {
    sentence: "The agent service rejected the saved agent key.",
    action: "Ask a workspace admin to check the agent key in Settings.",
  },
  out_of_credit: {
    sentence: "The agent service refused the request because the account has no remaining credit.",
    action: "Ask a workspace admin to check billing for the agent key.",
  },
  rate_limited: {
    sentence: "The agent service was busy and refused the request.",
    action: "Wait a few minutes, then re-run this item.",
  },
  timed_out: {
    sentence: "The agent took too long and was stopped.",
    action: RERUN,
  },
  output_too_large: {
    sentence: "The change was too large for one response.",
    action: "Edit the plan to cover fewer files, then re-run.",
  },
  input_too_large: {
    sentence: "The context for this item was too large to send to the agent.",
    action: "Narrow the item or plan fewer files, then re-run.",
  },
  format_error: {
    sentence: "The agent's reply could not be read.",
    action: RERUN,
  },
  did_not_apply: {
    sentence: "The proposed edit did not apply cleanly to the file.",
    action: "Re-run this item to generate it again against the current code.",
  },
  provider_error: {
    sentence: "The agent service returned an error.",
    action: RERUN,
  },
  model_unavailable: {
    sentence: "The agent model for this step is no longer available.",
    action: "Contact Kandryn support.",
  },
  model_no_access: {
    sentence: "The agent key for this workspace cannot use the model this step needs.",
    action: "Ask a workspace admin to check the agent key in Settings, Workspace, Agents.",
  },
  declined: {
    sentence: "The agent declined this request.",
    action: "Review the wording of the work item, then re-run.",
  },
  database_error: {
    sentence: "Kandryn could not reach its database.",
    action: "Re-run this item. If it happens again, contact support.",
  },
  no_agent_output: {
    sentence: "No agent produced a change.",
    action: "Open each agent's tab for the reason, then re-run this item.",
  },
  work_item_missing: {
    sentence: "The work item for this run no longer exists.",
    action: "Sync the project, then start a new run from the board.",
  },
  no_repository: {
    sentence: "No repository is connected to this project.",
    action: "Connect a repository to the project, then re-run.",
  },
  repo_unconfigured: {
    sentence: "The repository connected to this project needs to be set up again.",
    action: "Open the repository and set a valid URL, then re-run.",
  },
  repo_unreadable: {
    sentence: "Kandryn could not read the repository.",
    action: "Check that the saved Git credentials still have access to it, then re-run.",
  },
  git_no_credentials: {
    sentence: "No Git credentials are available for this repository.",
    action: "Ask a workspace admin to add a Git token in Settings.",
  },
  git_auth: {
    sentence: "The Git provider rejected the saved credentials.",
    action: "Update the Git token in Settings, then re-run.",
  },
  stale_branch: {
    sentence: "A file this change edits was changed in the repository after the run read it, so the change could not be committed.",
    action: RERUN,
  },
  run_timed_out: {
    sentence: "The run took too long and was stopped.",
    action: RERUN,
  },
  never_started: {
    sentence: "This run was created but never started.",
    action: RERUN,
  },
  item_closed: {
    sentence: "The work item was closed in the tracker, so this run was canceled.",
    action: "No action is needed.",
  },
  mockup_rejected: {
    sentence: "The drawing did not pass Kandryn's safety checks.",
    action: "Draw again.",
  },
  mockup_unreadable: {
    sentence: "The drawing came back in a form Kandryn could not read.",
    action: "Draw again.",
  },
  mockup_too_large: {
    sentence: "The drawing for these screens was larger than Kandryn keeps, so none of it was stored.",
    action: "Review these screens in the code changes instead.",
  },
  mockup_timed_out: {
    sentence: "Drawing the screens took too long and was stopped.",
    action: "Draw again.",
  },
  mockup_failed: {
    sentence: "The screen mockup could not be drawn.",
    action: "Draw again.",
  },
  mockup_not_applicable: {
    sentence: "This suggestion did not apply, so there is no screen to draw.",
    action: "Select a suggestion that applied, or re-run this item.",
  },
  mockup_no_source: {
    sentence: "None of the screens in this suggestion had source that could be drawn.",
    action: "Review these screens in the code changes instead.",
  },
  mockup_declined: {
    sentence: "The agent declined this request.",
    action: "Review these screens in the code changes instead.",
  },
  mockup_empty: {
    sentence: "The drawing of the screen after the change came back empty.",
    action: "Draw again.",
  },
  behavior_not_applicable: {
    sentence: "This suggestion did not apply, so there is no behavior to describe.",
    action: "Select a suggestion that applied, or re-run this item.",
  },
  behavior_no_kind: {
    sentence: "This suggestion does not change business behavior, so there is no table to prepare.",
    action: "No action is needed.",
  },
  behavior_no_source: {
    sentence: "None of the behavior files in this suggestion had content that could be read.",
    action: "Review these files in the code changes instead.",
  },
  behavior_no_rows: {
    sentence: "No scenario could be stated from this change and its acceptance criteria.",
    action: "Try again, or review the change in the code.",
  },
  behavior_unreadable: {
    sentence: "The table came back in a form Kandryn could not read.",
    action: "Try again.",
  },
  behavior_too_large: {
    sentence: "The table for this change was larger than Kandryn keeps, so none of it was stored.",
    action: "Review the change in the code instead.",
  },
  behavior_timed_out: {
    sentence: "Preparing the table took too long and was stopped.",
    action: "Try again.",
  },
  behavior_failed: {
    sentence: "The behavior table could not be prepared.",
    action: "Try again.",
  },
  behavior_declined: {
    sentence: "The agent declined this request.",
    action: "Review the change in the code instead.",
  },
  scan_again_overridden: {
    sentence: "This security gate was overridden, so this run cannot be scanned again.",
    action: "The override stands on the findings it was recorded against.",
  },
  scan_again_blocked: {
    sentence: "A critical or high finding blocks this security gate, so this run cannot be scanned again.",
    action: "Fix the finding in a new run, or record an override with a reason if you are allowed to.",
  },
  security_data_unavailable: {
    sentence: "Dependency results could not be checked: vulnerability data has not loaded.",
    action: "Kandryn retries automatically.",
  },
  security_data_stale: {
    sentence: "Vulnerability data is older than usual. Recent advisories may be missing.",
    action: "Kandryn retries automatically.",
  },
  invite_not_found: {
    sentence: "This invite link is not valid.",
    action: "Ask the person who invited you to send the invite again.",
  },
  invite_used: {
    sentence: "This invite has already been used.",
    action: "Sign in with the account that accepted it, or ask for a new invite.",
  },
  invite_expired: {
    sentence: "This invite has expired.",
    action: "Ask the person who invited you to send it again.",
  },
  invite_email_unverified: {
    sentence: "Your account has no verified email address yet.",
    action: "Verify your email address, then open the invite again.",
  },
  invite_email_mismatch: {
    sentence: "This invite was sent to a different email address than the one on your account.",
    action: "Sign in with the address the invite was sent to, or ask for an invite to this one.",
  },
  invite_already_member: {
    sentence: "You are already a member of this workspace.",
    action: "Go to your dashboard.",
  },
  invite_check_failed: {
    sentence: "Kandryn could not check this invite just now.",
    action: "Try again in a moment.",
  },
  // The signed-out landing page's one message for a link that is unknown,
  // used or expired. One sentence for all three, so the page says nothing
  // about whether a workspace sits behind the link.
  invite_unavailable: {
    sentence: "This invite link cannot be used.",
    action: "Ask the person who invited you to send a new invite.",
  },
  invite_email_failed: {
    sentence: "The invite was saved, but the email could not be sent.",
    action: "Copy the invite link and send it yourself, or resend the email from the invite list.",
  },
  credentials_unprotected: {
    sentence: "Credentials cannot be saved: this deployment is not set up to encrypt them.",
    action: "Ask your Kandryn administrator to finish the encryption setup, then save again.",
  },
  workspace_model_missing: {
    sentence: "This workspace has no agent credentials connected.",
    action: "Ask a workspace admin to connect them in Settings, Workspace, Agents.",
  },
  workspace_model_missing_admin: {
    sentence: "This workspace has no agent credentials connected.",
    action: "Connect them in Settings, Workspace, Agents.",
  },
  workspace_repository_missing: {
    sentence: "This workspace has no repository access connected for this repository.",
    action: "Ask a workspace admin to connect it in Settings, Workspace, Repository access.",
  },
  workspace_repository_missing_admin: {
    sentence: "This workspace has no repository access connected for this repository.",
    action: "Connect it in Settings, Workspace, Repository access.",
  },
  workspace_tracker_missing: {
    sentence: "This workspace has not connected the tracker this project uses.",
    action: "Ask a workspace admin to connect it in Settings, Workspace, under Jira or Azure DevOps.",
  },
  workspace_tracker_missing_admin: {
    sentence: "This workspace has not connected the tracker this project uses.",
    action: "Connect it in Settings, Workspace, under Jira or Azure DevOps.",
  },
  workspace_documentation_missing: {
    sentence: "This workspace has not connected that documentation tool.",
    action: "Ask a workspace admin to connect it in Settings, Workspace, under Confluence or Notion.",
  },
  workspace_documentation_missing_admin: {
    sentence: "This workspace has not connected that documentation tool.",
    action: "Connect it in Settings, Workspace, under Confluence or Notion.",
  },
  personal_connection_missing: {
    sentence: "This project is not shared with a workspace, and the connection it needs is not set up.",
    action: "Add it in Settings, My account.",
  },
  connection_move_nothing: {
    sentence: "You have no complete connection of that kind saved under My account.",
    action: "Paste the credential into the workspace's own field in Settings, Workspace instead.",
  },
  connection_move_exists: {
    sentence: "This workspace already has that connection.",
    action: "To change it, enter the new credential in the workspace's own field in Settings, Workspace.",
  },
  admin_only: {
    sentence: "Only an admin of this workspace can change this setting.",
    action: "Ask a workspace admin to make the change.",
  },
  run_active: {
    sentence: "This item is running now.",
    action: "Wait for that run to finish, then start another.",
  },
  action_busy: {
    sentence: "Someone else is doing this now.",
    action: "Wait for them to finish, then try again.",
  },
  cancel_not_allowed: {
    sentence: "Only the person who started this run, or a workspace admin, can cancel it.",
    action: "Ask them to cancel it.",
  },
  already_committed: {
    sentence: "This run has already been committed.",
    action: "Open its pull request.",
  },
  run_not_ready: {
    sentence: "This run is still working, so that cannot be done yet.",
    action: "Wait for it to finish, then try again.",
  },
  commit_file_changed: {
    sentence:
      "A file this change edits was changed or removed in the repository after the run read it, and the edit no longer fits. Nothing was committed.",
    action: "Regenerate to build the change against the latest code.",
  },
  commit_create_exists: {
    sentence:
      "A file this change creates now exists in the repository, and committing would overwrite it. Nothing was committed.",
    action: "Regenerate to build the change against the latest code.",
  },
  commit_head_moved: {
    sentence: "The default branch changed while this commit was being prepared, so nothing was written.",
    action: "Commit again to use the latest code.",
  },
  commit_never_read: {
    sentence:
      "This change touches a file Kandryn never reads or changes, such as a data export or a database file. Nothing was committed.",
    action: "Make that part of the change outside Kandryn.",
  },
  knowledge_never_read: {
    sentence:
      "Kandryn does not accept this kind of file, such as a data export, a database file or a health message, because it can hold patient records. It was not stored.",
    action: "Upload a document that describes the system instead.",
  },
  held_item_busy: {
    sentence: "Held: another run on this item was already in progress when this one was due, so it did not start.",
    action: "Start it again once that run has finished.",
  },
  held_starter_left: {
    sentence: "Held: the person who scheduled this run is no longer in this project's workspace, so it did not start.",
    action: "A member of the workspace can run the item again.",
  },
  decision_never_started: {
    sentence: "This run's plan was approved or edited, but the run never started.",
    action: RERUN,
  },
  project_name_mismatch: {
    sentence: "The name typed does not match this project's name, so nothing was deleted.",
    action: "Type the project's name exactly as shown, then delete again.",
  },
  project_run_in_flight: {
    sentence: "A run on this project is in progress, so the project was not deleted.",
    action: "Wait for the run to finish or cancel it, then delete again.",
  },
  project_documents_storage: {
    sentence: "This project has uploaded documents and document storage is not set up, so they cannot be removed. Nothing was deleted.",
    action: "Ask the person who runs this deployment to set up document storage, then delete again.",
  },
  project_documents_not_removed: {
    sentence: "Kandryn could not remove this project's uploaded documents from storage, so the project was not deleted.",
    action: "Try again. Documents already removed stay removed, and the rest are kept until the delete completes.",
  },
  project_deleting: {
    sentence: "This project is being deleted, so no run can start on it.",
    action: "If the delete does not finish, the project can be used again in a few minutes.",
  },
  project_delete_in_progress: {
    sentence: "This project is already being deleted.",
    action: "Wait a few minutes, then refresh the page.",
  },
  project_move_not_allowed: {
    sentence: "Only the person who created this personal project can move it, and only into a workspace where they are an admin.",
    action: "Ask the person who created it to move it.",
  },
  project_move_already_shared: {
    sentence: "This project already belongs to a workspace.",
    action: "Nothing to move.",
  },
  project_move_missing_connection: {
    sentence: "This workspace is missing a connection the project needs, so the project was not moved.",
    action: "Connect it in Settings, Workspace, then move the project again.",
  },
  project_move_duplicate: {
    sentence: "This workspace already has a project for the same tracker project, so this one was not moved.",
    action: "Open the workspace's project instead, or delete this personal one.",
  },
  legacy_task_flow_retired: {
    sentence: "The old single-task flow is closed. Your tasks are still there to read, but they can no longer be changed or committed from here.",
    action: "Create a project and run the work from its board.",
  },
  workspace_not_member: {
    sentence: "You are not a member of that workspace.",
    action: "Choose one of the workspaces listed.",
  },
  last_admin: {
    sentence: "This person is the workspace's last admin, so they cannot be removed or made a member.",
    action: "Make another member an admin first.",
  },
  member_not_found: {
    sentence: "That person is not a member of this workspace.",
    action: "Reload the member list.",
  },
  server_error: {
    sentence: "Something went wrong on our side and the request did not complete.",
    action: "Try again. If it keeps happening, contact support with the reference shown.",
  },
  request_failed: {
    sentence: "This request could not be completed.",
    action: "Check what was entered and try again. If it keeps happening, contact support with the reference shown.",
  },
  graph_clone_failed: {
    sentence: "The indexing service could not copy this repository.",
    action: "Check the repository's connection, then rebuild the index. If it keeps failing, contact support and quote the reference.",
  },
  graph_extract_failed: {
    sentence: "The indexing service could not build an index for this repository.",
    action: "Rebuild the index. If it keeps failing, contact support and quote the reference.",
  },
  graph_extract_timeout: {
    sentence: "Indexing this repository took longer than the indexing service allows.",
    action: "Rebuild the index. If it keeps failing, contact support and quote the reference.",
  },
  graph_index_failed: {
    sentence: "The last index of this repository did not finish.",
    action: "Rebuild the index. If it keeps failing, contact support and quote the reference.",
  },
  graph_no_url: {
    sentence: "This repository has no URL, so it cannot be indexed.",
    action: "Set the repository's URL in its settings, then rebuild the index.",
  },
  graph_not_configured: {
    sentence: "Indexing is not configured for this deployment.",
    action: "Runs still work, with keyword file selection. Contact support to turn indexing on.",
  },
  graph_handoff_refused: {
    sentence: "The indexing service refused the request to index this repository.",
    action: "Kandryn tries again within a few minutes. If it keeps happening, contact support and quote the reference.",
  },
  graph_handoff_unreachable: {
    sentence: "The indexing service could not be reached.",
    action: "Kandryn tries again within a few minutes. If it keeps happening, contact support and quote the reference.",
  },
  m_not_enabled: {
    sentence: "M support is not turned on for this workspace.",
    action: "The stack and the files Kandryn never reads are still shown on the repository page.",
  },
  m_generation_unavailable: {
    sentence: "M generation is not available yet.",
    action: "The stack and the files Kandryn never reads are still shown on the repository page.",
  },
  m_action_unavailable: {
    sentence: "This step is not available for M repositories yet.",
    action: "Do this step in your own account, with your own tools.",
  },
  m_routine_compiled: {
    sentence: "This routine is generated from other definitions, so Kandryn does not change it.",
    action: "Change what it is generated from, then generate it again in your own account.",
  },
  m_routine_do_not_modify: {
    sentence: "This routine says it should not be modified, and its package is not one this project owns.",
    action: "Ask the package's owners for the change, or add the package to the owned packages in project settings if your team owns it.",
  },
  m_build_piece_changed: {
    sentence: "The change altered the build piece of the routine's second line, which only the release tooling sets.",
    action: "Re-run this item.",
  },
  m_line2_moved: {
    sentence: "The change moved or removed the routine's second line, which Kandryn keeps in place.",
    action: "Re-run this item.",
  },
  m_new_routine_exists: {
    sentence: "A new routine was given the name of a routine that already exists.",
    action: "Re-run this item, or name the new routine in the work item.",
  },
  m_new_routine_not_owned: {
    sentence: "A new routine was named outside the packages this project owns.",
    action: "Set the owned packages or prefixes in project settings, then re-run this item.",
  },
  m_new_routine_name: {
    sentence: "A new routine's file name is not a valid routine name.",
    action: "Re-run this item.",
  },
  m_new_routine_settings: {
    sentence: "A new routine needs the package version and the site and programmer text from project settings, and a routine of that package version to take the version date from.",
    action: "Fill them in on the VistA tab of project settings, then re-run this item.",
  },
  m_code_above_first_entry: {
    sentence: "This change adds code above the routine's first line of code or entry point, which would change what every call to the routine does.",
    action: "Re-run this item.",
  },
  m_label_duplicate: {
    sentence: "This change adds a label the routine already has.",
    action: "Re-run this item.",
  },
  m_routine_not_in_plan: {
    sentence: "This change edits a routine that is not in the plan.",
    action: "Edit the plan to include the routine, then generate again.",
  },
  m_plan_failed: {
    sentence: "Planning did not produce a plan, so no routine was changed.",
    action: "Re-run this item, or edit the plan by hand and generate from it.",
  },
  m_declined: {
    sentence: "No code change proposed.",
    action: "Read the reason and the list of what is needed. Those items are made outside Kandryn.",
  },
  m_not_scored: {
    sentence: "This change was not scored, so it cannot be committed.",
    action: "Re-run this item.",
  },
  rank_change_not_shown: {
    sentence: "This change was too large to show to the scorer in full, so it was not scored.",
    action: "Read the change yourself before deciding, or split the work item so each change is smaller, then re-run.",
  },
  m_index_building: {
    sentence: "The routine index for this repository is still being built. Try again in a few minutes.",
    action: "The repository page shows how far the index has got.",
  },
  m_index_failed: {
    sentence: "The routine index for this repository could not be built, so an M run cannot start.",
    action: "A workspace admin can rebuild the index on the repository page.",
  },
  m_index_partial: {
    sentence: "The routine index for this repository is incomplete, so an M run cannot start.",
    action: "A workspace admin can rebuild the index on the repository page.",
  },
  m_packages_unknown: {
    sentence: "The packages this change touches could not be worked out, because the routine index is not available.",
    action: "Read the routine names in the plan and the changes, or rebuild the routine index from the repository page.",
  },
  m_package_outside_plan: {
    sentence: "This candidate changed a routine in a package the plan did not name.",
    action: "Check that change against the plan before you commit it.",
  },
  m_check_not_run: {
    sentence: "Kandryn's text checks could not run on this routine.",
    action: "Nothing else about the change is affected. Run the VA checker in your own account, and quote the reference if you contact support.",
  },
  vista_release_invalid: {
    sentence: "The release settings could not be saved as written.",
    action: "Give the package version as digits and dots, the patch id as NAMESPACE*version*number or leave it to be assigned, and the site and programmer text in capitals, at most 60 characters.",
  },
  code_index_failed: {
    sentence: "The routine index stopped before it finished.",
    action: "A workspace admin can rebuild the index. If it keeps failing, contact support and quote the reference.",
  },
  code_index_tree_unreadable: {
    sentence: "The repository's file list could not be read, so no routines were indexed.",
    action: "A workspace admin can check the repository's connection, then rebuild the index.",
  },
  code_index_tree_truncated: {
    sentence: "The repository has more files than the provider lists at once, so it could not be indexed in full.",
    action: "Nothing was indexed. Contact support and quote the reference.",
  },
  code_index_no_files_read: {
    sentence: "None of the repository's routine files could be read.",
    action: "A workspace admin can check the repository's connection, then rebuild the index.",
  },
  code_index_not_enabled: {
    sentence: "M support is not turned on for this workspace, so routines are not indexed.",
    action: "The stack and the files Kandryn never reads are still shown on the repository page.",
  },
  code_index_not_applicable: {
    sentence: "Only M repositories have a routine index.",
    action: "Nothing needs to be done.",
  },
  vista_settings_not_applicable: {
    sentence: "VistA settings apply only to a project whose workspace has M support turned on.",
    action: "Nothing needs to be done.",
  },
  vista_owned_invalid: {
    sentence: "The owned packages could not be saved as written.",
    action: "Give package names as the package list writes them, and prefixes as 1 to 8 letters or digits starting with a letter, at most 50 of each.",
  },
  graph_not_for_m: {
    sentence: "An M repository is indexed by the routine index, not the repository graph.",
    action: "Rebuild the routine index instead.",
  },
  dependency_m_no_manifest: {
    sentence: "M has no package manifest, so there is nothing to check.",
    action: "Nothing needs to be done.",
  },
  no_repository_files_read: {
    sentence: "Generated without reading any file from this repository.",
    action: "Check each change against the repository before you commit it.",
  },
  dependency_match_failed: {
    sentence: "Kandryn could not compare this repository's packages with the vulnerability data.",
    action: "It is tried again automatically within the hour. If it keeps failing, contact support and quote the reference.",
  },
  dependency_read_failed: {
    sentence: "The dependency files could not be read.",
    action: "Kandryn tries again on its next refresh, or read them again now.",
  },
  dependency_read_failed_member: {
    sentence: "The dependency files could not be read.",
    action: "Kandryn tries again on its next refresh. For a fresh read sooner, ask a workspace admin.",
  },
  secret_check_failed: {
    sentence: "The check for secrets in the added lines could not run.",
    action: "The security scan is not affected. Reload the page to try again. If it keeps happening, contact support with the reference shown.",
  },
  dependency_tree_unreadable: {
    sentence: "The repository's file list could not be read, so its dependencies are unknown.",
    action: "Check the repository's access token in Settings, then read the dependencies again.",
  },
  dependency_tree_unreadable_member: {
    sentence: "The repository's file list could not be read, so its dependencies are unknown.",
    action: "Ask a workspace admin to check the repository's connection and read the dependencies again.",
  },
  dependency_tree_truncated: {
    sentence: "The repository has more files than the provider lists at once, so some dependency files may be missing.",
    action: "The dependencies that were found are shown. Nothing needs to be done.",
  },
  dependency_read_interrupted: {
    sentence: "A dependency read stopped before it finished.",
    action: "Kandryn tries again on its next refresh.",
  },
  dependency_repository_no_url: {
    sentence: "This repository has no address saved, so its dependencies cannot be read.",
    action: "Set the repository's URL in its settings, then read the dependencies again.",
  },
  dependency_repository_no_url_member: {
    sentence: "This repository has no address saved, so its dependencies cannot be read.",
    action: "Ask a workspace admin to set the repository's URL in its settings.",
  },
  unknown: {
    sentence: "The agent stopped for a reason Kandryn could not identify.",
    action: RERUN,
  },
};

/**
 * The two refusals that name a person (TA-5). The name is a display name from
 * Clerk (`displayNameOf`), never an email address; everything around it is
 * fixed text.
 */
export function runActiveFailure(name: string): FailureCopy {
  return { code: "run_active", sentence: `Running now, started by ${name}.`, action: FAILURE_COPY.run_active.action };
}

/** A scheduled run on the item counts as active from 15 minutes before its time. */
export function runScheduledSoonFailure(name: string): FailureCopy {
  return {
    code: "run_active",
    sentence: `A run on this item, scheduled by ${name}, starts within 15 minutes.`,
    action: "Wait for that run to finish, or cancel it, then start another.",
  };
}

export function actionBusyFailure(name: string): FailureCopy {
  return { code: "action_busy", sentence: `${name} is doing this now.`, action: FAILURE_COPY.action_busy.action };
}

export const FAILURE_CODES = Object.keys(FAILURE_COPY) as FailureCode[];

/**
 * The refusals a run can stop on for a missing connection (TA-3). A run stores
 * the sentence as its error, and reads back as the member wording: the run
 * page is read by everyone on the project, and that wording also names where
 * an admin connects it.
 */
const CONNECTION_MISSING_CODES: FailureCode[] = [
  "workspace_model_missing",
  "workspace_repository_missing",
  "workspace_tracker_missing",
  "workspace_documentation_missing",
  "personal_connection_missing",
];

export function isFailureCode(value: unknown): value is FailureCode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(FAILURE_COPY, value);
}

/** The copy for a stored code. Anything that is not a known code reads as `unknown`. */
export function describeFailure(code: unknown): FailureCopy {
  const c: FailureCode = isFailureCode(code) ? code : "unknown";
  return { code: c, ...FAILURE_COPY[c] };
}

/**
 * Why one dependency file was not read in full (SD-1b), keyed on the reason
 * code stored in `dependency_snapshots.manifests`. Never provider text.
 */
export const DEPENDENCY_MANIFEST_COPY: Record<
  "not_found" | "too_large" | "read_failed" | "parse_failed" | "manifest_unsupported" | "unresolved" | "over_cap",
  string
> = {
  not_found: "This file was listed but could not be found when it was read.",
  too_large: "This file is larger than 10 MB and was not read.",
  read_failed: "This file could not be read from the repository.",
  parse_failed: "This file could not be understood, so its dependencies are unknown.",
  manifest_unsupported: "Kandryn cannot read this kind of dependency file yet.",
  unresolved: "Some versions in this file are set elsewhere, such as a parent or a shared file, and were not read.",
  over_cap: "This file lists more dependencies than Kandryn stores; the rest were not read.",
};

/**
 * Why one file of a suggestion did not apply (0058), as a reviewer reads it.
 * Keyed on `suggestion_files.apply_reason`, never on the wording of
 * `apply_error`. `other`, null and anything unknown have no entry: the page
 * shows its generic wording for those, as it did before the reason existed.
 */
export const APPLY_REASON_COPY: Record<Exclude<ApplyReason, "other">, { sentence: string; action: string }> = {
  no_match: { sentence: "The agent's edit quoted text that is not in the file.", action: RERUN },
  multiple_matches: { sentence: "The agent's edit quoted text that appears more than once in the file.", action: RERUN },
  overlap: { sentence: "Two parts of the agent's edit touched the same lines.", action: RERUN },
  missing_file: { sentence: "The agent tried to change a file that does not exist.", action: RERUN },
  create_exists: { sentence: "The agent tried to create a file that already exists.", action: RERUN },
  repair_failed: {
    sentence: "The agent's edit did not match the file, and one automatic correction did not fix it.",
    action: RERUN,
  },
};

/**
 * A file refused because it is never read (M-0). Stored as reason `other`
 * with `apply_detail.neverRead` set to the kind, so no CHECK had to change.
 */
export const NEVER_READ_APPLY_COPY = {
  sentence: "Kandryn never reads or changes this kind of file, such as a data export or a database file, so this file was not changed.",
  action: "If the change is needed, make it outside Kandryn.",
} as const;

const NEVER_READ_DETAIL_KINDS = new Set(["global_export", "transport", "database", "health_message", "environment"]);

/**
 * An M edit whose one correction matched the file but changed the spacing of
 * a part of the line it did not change (M-3f). Stored as reason
 * `repair_failed` with `apply_detail.repairOutcome = "spacing_changed"`, so no
 * CHECK had to change.
 */
export const SPACING_CHANGED_APPLY_COPY = {
  sentence:
    "The agent's corrected edit changed the spacing of parts of the line it was not meant to change, so it was not applied.",
  action: RERUN,
} as const;

export interface ApplyReasonCopy {
  reason: Exclude<ApplyReason, "other"> | "never_read";
  sentence: string;
  action: string;
}

/**
 * The copy for a stored apply reason, or null when the page should use its
 * generic wording. A never-read refusal (M-0) is recognized from the detail.
 */
export function describeApplyReason(reason: unknown, detail?: unknown): ApplyReasonCopy | null {
  const kind = detail && typeof detail === "object" ? (detail as Record<string, unknown>).neverRead : undefined;
  if (typeof kind === "string" && NEVER_READ_DETAIL_KINDS.has(kind)) return { reason: "never_read", ...NEVER_READ_APPLY_COPY };
  const outcome = detail && typeof detail === "object" ? (detail as Record<string, unknown>).repairOutcome : undefined;
  if (reason === "repair_failed" && outcome === "spacing_changed") return { reason: "repair_failed", ...SPACING_CHANGED_APPLY_COPY };
  if (typeof reason !== "string" || !Object.prototype.hasOwnProperty.call(APPLY_REASON_COPY, reason)) return null;
  const r = reason as Exclude<ApplyReason, "other">;
  return { reason: r, ...APPLY_REASON_COPY[r] };
}

/**
 * The path repair, in the reviewer's words (Edit reliability 2). `moved` is
 * the one amber line on a file whose edit landed on a different, real path:
 * a reviewer must never find out about a path change by accident. `similar`
 * is the line under the missing_file sentence, naming the real files that
 * were close, when there were any. Both are null otherwise. The detail is
 * stored jsonb, so every field is checked rather than trusted.
 */
export interface PathRepairCopy {
  moved: string | null;
  similar: string | null;
}

export function describePathRepair(detail: unknown, reason: unknown): PathRepairCopy {
  const d = detail && typeof detail === "object" ? (detail as Record<string, unknown>) : {};
  const original = typeof d.originalPath === "string" ? d.originalPath : null;
  const chosen = typeof d.chosenPath === "string" ? d.chosenPath : null;
  const candidates = Array.isArray(d.pathCandidates)
    ? d.pathCandidates.filter((p): p is string => typeof p === "string" && p.length > 0)
    : [];
  return {
    moved:
      original && chosen
        ? `The agent aimed at ${original}. That file does not exist. The edit was applied to ${chosen}, where it matched.`
        : null,
    similar: reason === "missing_file" && candidates.length > 0 ? `Similar files: ${candidates.join(", ")}` : null,
  };
}

function field(err: unknown, key: string): unknown {
  return err != null && typeof err === "object" ? (err as Record<string, unknown>)[key] : undefined;
}

function messageOf(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return "";
}

const DECLINED_ERROR_NAME = "DeclinedError";

/**
 * A provider answered normally (HTTP 200) with a stop reason that says it
 * declined to do the work: Anthropic's `stop_reason: "refusal"`, OpenAI's
 * `finish_reason: "content_filter"`. Reading `content` from such a reply gives
 * an empty or partial string, which then surfaces as a parse error, so the
 * reader is told "could not be read" when the truth is "would not". Thrown by
 * `throwIfDeclined`, classified as `declined`.
 */
export class DeclinedError extends Error {
  constructor(public readonly stopReason: string) {
    super(`The provider declined the request (stop reason ${stopReason}).`);
    this.name = DECLINED_ERROR_NAME;
  }
}

/**
 * THE one place a declined reply is recognised (B5). Takes either SDK's reply
 * as it arrives: an Anthropic message (`stop_reason`) or an OpenAI chat
 * completion (`choices[0].finish_reason`). Every call site that reads a
 * reply's text calls this first.
 */
export function throwIfDeclined(reply: unknown): void {
  const stop = field(reply, "stop_reason");
  if (stop === "refusal") throw new DeclinedError(stop);
  const choices = field(reply, "choices");
  const finish = Array.isArray(choices) ? field(choices[0], "finish_reason") : undefined;
  if (finish === "content_filter") throw new DeclinedError(finish);
}

const PG_SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * Classify why ONE agent produced nothing. Takes the thrown value (preferred:
 * it carries an SDK's `status` and error class) or, for old rows, a message.
 */
export function classifyAgentFailure(err: unknown): FailureCode {
  const msg = messageOf(err);
  const name = String(field(err, "name") ?? "");
  const status = Number(field(err, "status"));
  const causeCode = field(field(err, "cause"), "code");

  // A normal reply whose stop reason says the provider declined (B5). Before
  // the parse-error shapes below, which an empty declined reply would match.
  if (name === DECLINED_ERROR_NAME) return "declined";

  // Ours: aiService says so when a reply hit the token ceiling.
  if (/token ceiling and was cut off/i.test(msg)) return "output_too_large";

  // Database before anything that might match its text by accident: a
  // Drizzle-wrapped pg error is "Failed query: <SQL> params: <values>".
  if (/^Failed query:/i.test(msg) || name === "DrizzleQueryError") return "database_error";
  if (typeof causeCode === "string" && PG_SQLSTATE.test(causeCode)) return "database_error";
  if (/connection terminated|timeout exceeded when trying to connect|too many clients|remaining connection slots/i.test(msg)) {
    return "database_error";
  }

  // No key at all: both SDKs refuse before sending anything.
  if (/could not resolve authentication method|environment variable is missing or empty|api key not configured/i.test(msg)) {
    return "no_credentials";
  }

  // Out of credit is a 400 on one provider and a 429 on the other, so it is
  // tested before the status codes and must not read as "busy".
  if (/credit balance|insufficient_quota|exceeded your current quota|billing/i.test(msg)) return "out_of_credit";

  if (/prompt is too long|context_length_exceeded|maximum context length|request too large/i.test(msg) || status === 413) {
    return "input_too_large";
  }

  if (status === 401 || status === 403 || /authentication_error|permission_error|incorrect api key|invalid x-api-key/i.test(msg)) {
    return "invalid_credentials";
  }
  if (status === 429 || status === 529 || /rate.?limit|overloaded/i.test(msg)) return "rate_limited";

  if (/timed out|timeout/i.test(name) || /request timed out|ETIMEDOUT|request was aborted/i.test(msg) || name === "AbortError") {
    return "timed_out";
  }

  if (name === "ZodError" || name === "SyntaxError" || /non-text block|Unexpected token|not valid JSON|JSON at position|Unexpected end of JSON/i.test(msg)) {
    return "format_error";
  }

  // The provider does not know the model: retired, mistyped, or not offered to
  // this account. Both answer 404: Anthropic with a `not_found_error` body that
  // names the model, OpenAI with `code: "model_not_found"`. Re-running cannot
  // fix it, so it must not read as a transient provider error. A bare 404 is
  // NOT enough: a git read, a Confluence or Notion push can 404 inside the same
  // routes, and naming the model for those would send the reader to support
  // for a missing page. The text match covers stored messages.
  if (
    /not_found_error|model_not_found/i.test(msg) ||
    field(err, "code") === "model_not_found" ||
    (status === 404 && /\bmodel\b/i.test(msg))
  ) {
    return "model_unavailable";
  }

  if (Number.isFinite(status) && status >= 400) return "provider_error";
  if (/connection error|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket hang up/i.test(msg)) return "provider_error";

  return "unknown";
}

/**
 * Classify why a whole run stopped, from `runs.error`. Every prefix below is
 * written by Kandryn itself (runService, commitResolver, the dispatcher's
 * sweeps, sync); anything else falls through to the agent classifier, which
 * knows provider and database shapes.
 */
export function classifyRunError(error: unknown): FailureCode {
  const msg = messageOf(error);
  if (!msg) return "unknown";
  if (msg.startsWith("No agent produced a suggestion")) return "no_agent_output";
  if (msg.startsWith("No suggestion could be applied")) return "did_not_apply";
  if (msg.startsWith("Work item not found")) return "work_item_missing";
  if (msg.startsWith("No repository is connected")) return "no_repository";
  if (msg.startsWith("Repository needs reconfiguration")) return "repo_unconfigured";
  if (msg.startsWith("Kandryn could not read")) return "repo_unreadable";
  if (msg.startsWith("The branch changed while this run was in progress")) return "stale_branch";
  // An auto commit stores these two sentences as the run's error.
  if (msg.startsWith(FAILURE_COPY.commit_create_exists.sentence)) return "commit_create_exists";
  if (msg.startsWith(FAILURE_COPY.commit_head_moved.sentence)) return "commit_head_moved";
  // Written by the dispatcher (scheduledDispatch.ts and its release sweep).
  if (msg.startsWith(FAILURE_COPY.held_item_busy.sentence)) return "held_item_busy";
  if (msg.startsWith(FAILURE_COPY.held_starter_left.sentence)) return "held_starter_left";
  if (msg.startsWith(FAILURE_COPY.decision_never_started.sentence)) return "decision_never_started";
  if (msg.startsWith("Run timed out")) return "run_timed_out";
  if (msg.startsWith("Run was never started")) return "never_started";
  if (msg.startsWith("Item closed in")) return "item_closed";
  // The M generation gate (M-1) stores its own sentence.
  if (msg.startsWith(FAILURE_COPY.m_not_enabled.sentence)) return "m_not_enabled";
  if (msg.startsWith(FAILURE_COPY.m_generation_unavailable.sentence)) return "m_generation_unavailable";
  // An M run (M-3c) stores these sentences as its error.
  for (const code of ["m_plan_failed", "m_index_building", "m_index_failed", "m_index_partial"] as const) {
    if (msg.startsWith(FAILURE_COPY[code].sentence)) return code;
  }
  if (/^No (GitHub|Azure Repos|Git)[\w ]* credentials are available/i.test(msg)) return "git_no_credentials";
  for (const code of CONNECTION_MISSING_CODES) {
    if (msg.startsWith(FAILURE_COPY[code].sentence)) return code;
  }
  if (/bad credentials|401 unauthorized|authentication failed/i.test(msg)) return "git_auth";
  return classifyAgentFailure(msg);
}

/**
 * What `runs.agent_failures` holds after one generation: `{ agent, code }` per
 * failure (generation agents, and ranking under its own name), never the
 * message, and null when nothing failed. Written on every generation, so a
 * regeneration REPLACES the previous attempt's list rather than adding to it.
 */
export function storedFailures(
  failures: ReadonlyArray<{ agent: string; code: FailureCode; detail?: FailureDetail }>,
): Array<{ agent: string; code: FailureCode; detail?: FailureDetail }> | null {
  if (failures.length === 0) return null;
  return failures.map((f) => {
    // Safe facts only (M-3c): codes and counts, re-checked on the way in.
    const detail = sanitizeFailureDetail(f.detail);
    return detail ? { agent: f.agent, code: f.code, detail } : { agent: f.agent, code: f.code };
  });
}

/** One plain line per kind of unreadable reply (M-3c). */
export const PARSE_KIND_LINES: Record<ParseKind, string> = {
  empty: "The reply was empty.",
  cut_off: "The reply was cut off at the output limit.",
  wrong_shape: "The reply was not in the expected shape.",
  invalid_characters: "The reply held text that is not valid JSON.",
};

/**
 * The one-line reason under a failed agent's sentence (M-3c), from the safe
 * facts alone. Null when the facts say nothing a reader can use.
 */
export function failureDetailLine(raw: unknown): string | null {
  const d = sanitizeFailureDetail(raw);
  if (!d) return null;
  const n = (v: number) => v.toLocaleString("en-US");
  const sizes = [
    d.requestChars != null ? `request ${n(d.requestChars)} characters` : null,
    d.outputTokens != null ? `reply ${n(d.outputTokens)} tokens` : d.replyChars != null ? `reply ${n(d.replyChars)} characters` : null,
  ].filter(Boolean);
  const tail = sizes.length ? ` (${sizes.join(", ")})` : "";
  let line: string | null = null;
  if (d.parseKind) line = PARSE_KIND_LINES[d.parseKind];
  else if (d.statusClass === "4xx") line = `The provider refused the request${d.errorType ? ` (${d.errorType})` : ""}.`;
  else if (d.statusClass === "5xx") line = "The provider had an error of its own.";
  else if (d.statusClass === "network") line = "The provider could not be reached.";
  return line ? `${line.replace(/\.$/, "")}${tail}.` : null;
}

export interface PublicAgentFailure extends FailureCopy {
  agent: string;
  /** The one-line reason from the stored facts (M-3c), or absent. */
  reason?: string;
}

/**
 * `runs.agent_failures` as a browser may see it. Only the stored CODE is read:
 * a row written before the code existed carries a raw `message`, and that is
 * shown as `unknown` rather than classified, so no old text is ever echoed.
 */
export function publicAgentFailures(value: unknown, keySource?: string | null): PublicAgentFailure[] | null {
  if (!Array.isArray(value)) return null;
  const out: PublicAgentFailure[] = [];
  for (const f of value) {
    const agent = field(f, "agent");
    if (typeof agent !== "string" || !/^[a-z0-9_-]{1,32}$/i.test(agent)) continue;
    const code = field(f, "code");
    const mapped = typeof code === "string" && code in FAILURE_COPY ? forKeySource(code as FailureCode, keySource) : code;
    const reason = failureDetailLine(field(f, "detail"));
    out.push({ agent, ...describeFailure(mapped), ...(reason ? { reason } : {}) });
  }
  return out;
}

/**
 * A run row with its error text replaced (B6). `error` keeps its name and type
 * so every existing reader keeps working, but now holds the fixed sentence;
 * `failure` adds the code and the action; `agentFailures` loses `message`.
 *
 * A stored security scan leaves through here too, read through
 * normalizeAegisScan (SEC-1): informational notes become observations and stop
 * counting, on scans of every era. The stored row is never rewritten, and the
 * claim's time a running scan keeps beside its previous result is dropped.
 */
export function publicRun<T extends { error?: string | null; agentFailures?: unknown; agentKeySource?: string | null }>(
  run: T,
): Omit<T, "error" | "agentFailures" | "approvedByUserId"> & {
  error: string | null;
  failure: FailureCopy | null;
  agentFailures: PublicAgentFailure[] | null;
  noRepositoryFiles: FailureCopy | null;
} {
  // Who approved a parked plan is shown by name (TA-8, GET /runs/:id adds
  // `approvedByName`); the user id is not a handle any page needs.
  const { approvedByUserId: _approver, ...withoutApprover } = run as T & { approvedByUserId?: unknown };
  const failure = run.error ? describeFailure(forKeySource(classifyRunError(run.error), run.agentKeySource)) : null;
  const stored = (run as { securityScan?: unknown }).securityScan;
  const securityScan =
    stored && typeof stored === "object" && Array.isArray((stored as AegisScanResult).findings)
      ? (() => {
          const { claimedAt: _c, ...rest } = stored as AegisScanResult & { claimedAt?: string };
          return { securityScan: normalizeAegisScan(rest as AegisScanResult) };
        })()
      : {};
  // M-1: generation saw no file from the repository. An amber note, never a failure.
  const manifest = (run as { contextManifest?: unknown }).contextManifest as { repositoryFilesRead?: unknown } | null | undefined;
  const noRepositoryFiles = manifest?.repositoryFilesRead === 0 ? describeFailure("no_repository_files_read") : null;
  return {
    ...(withoutApprover as unknown as Omit<T, "error" | "agentFailures" | "approvedByUserId">),
    ...securityScan,
    error: failure ? failure.sentence : null,
    failure,
    agentFailures: publicAgentFailures(run.agentFailures, run.agentKeySource),
    noRepositoryFiles,
  };
}

/**
 * A model the provider would not serve means two different things depending
 * on whose key asked (0055). On Kandryn's own key it is Kandryn's problem, and
 * support is the right place to send someone. On the customer's own key it is
 * most often that key's access (an organisation without the model, or one on
 * zero retention), which only a workspace admin can fix, so sending them to
 * Kandryn support would be a dead end. A source of null is a run from before
 * the source was recorded, and keeps the general sentence.
 */
export function forKeySource(code: FailureCode, source: string | null | undefined): FailureCode {
  if (code !== "model_unavailable") return code;
  return source === "personal" || source === "workspace" ? "model_no_access" : code;
}
