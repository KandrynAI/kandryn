import type { StackProfile } from "./detector.js";
import type { ChangePlan } from "../../../../shared/types/changePlan.js";
import { buildStackAwarePrompt } from "../services/stackPromptBuilder.js";
import { activeRuleSet, buildSecurityRulesBlock, type RuleSet } from "../services/rulePacks/rulePack.js";
import { isMProfile } from "../../../../shared/types/stack.js";
import {
  M_BEHAVIOUR,
  M_OUTPUT_RULES,
  M_PERSONA,
  M_PLAN_RULES,
  M_RELATED_HEADING,
  M_RULE_BLOCK,
  describeMStack,
  mStackSection,
} from "../services/mGen/promptText.js";

type Task = {
  title: string;
  description?: string | null;
  acceptanceCriteria?: string | null;
  /**
   * Compiled project context (Project Context part 1), or null/absent when
   * there is none. Rendered by taskSection so the single-file and plan-aware
   * prompts carry byte-identical background.
   */
  contextPack?: string | null;
  /**
   * The project's UI style guide (0042), or null/absent. Carried as its own
   * field rather than folded into contextPack so that buildPlannerPrompt —
   * which takes only the context pack — cannot receive it by accident.
   */
  styleGuide?: string | null;
  /**
   * The "Files in this repository" block (repoPaths.buildRepoPathBlock), or
   * null when the tree could not be read. Rendered by both generation
   * prompts, never by the planner, which has its own directory listing.
   */
  fileList?: string | null;
};

function fileListSection(task: Task): string {
  return task.fileList?.trim() ? `${task.fileList.trim()}\n\n` : "";
}

// Shared output contract for both the single-file (Phase 1) and plan-aware
// (Phase 2) prompts: the FileOp JSON shape + hunk rules + a worked example.
const FILE_OP_OUTPUT_RULES = `## Output Format
Return a single JSON object with this exact structure:
\`\`\`json
{
  "explanation": "<brief explanation of what changed and why>",
  "files": [ <one or more file operations> ]
}
\`\`\`

Each file operation is exactly one of:
- **Create a new file** — full content:
  \`{ "op": "create", "path": "relative/path.ext", "content": "<entire file contents>" }\`
- **Change an existing file** — search/replace hunks (NEVER reproduce the whole file):
  \`{ "op": "edit", "path": "relative/path.ext", "hunks": [ { "search": "<exact existing text>", "replace": "<new text>" } ] }\`
- **Remove a file**:
  \`{ "op": "delete", "path": "relative/path.ext" }\`

### Hunk rules (edits) — follow exactly, or the change will be rejected
- To create a new file use \`create\` with the full content. To change an existing file use \`edit\` with hunks. **Never reproduce a whole existing file.**
- \`search\` must match the existing file **exactly, character for character, including indentation and line breaks**. Do not reformat, retab, or "clean up" the surrounding text.
- \`search\` must be **unique** in the file. Include enough surrounding context — the enclosing method signature, a preceding comment, a nearby distinctive line — that the block appears **exactly once**. A bare \`}\` or a lone \`return;\` matches many places and will be rejected.
- Keep hunks **minimal**: one hunk per logical change, not one hunk spanning a whole class.
- Hunks **may not overlap**.
- Every \`search\` is matched against the original file as given, never against the result of an earlier hunk in the same reply.
- Use \`create\` only for a path that is not in the repository. To change an existing file, use \`edit\`.

### Worked example — filling in a method body
Existing file \`Services/ReportingService.cs\` contains:
\`\`\`csharp
public async Task<AgingReport> GetClaimsAgingAsync(int policyId)
{
    // TODO: implement aging buckets
    throw new NotImplementedException();
}
\`\`\`
A correct edit (note the \`search\` includes the signature line for uniqueness, matches indentation exactly, and does not reproduce the rest of the file):
\`\`\`json
{
  "explanation": "Implement the claims aging buckets.",
  "files": [
    {
      "op": "edit",
      "path": "Services/ReportingService.cs",
      "hunks": [
        {
          "search": "    // TODO: implement aging buckets\\n    throw new NotImplementedException();",
          "replace": "    var buckets = new[] { (0, 30, \\"0-30 days\\"), (31, 60, \\"31-60 days\\") };\\n    return await BuildReportAsync(policyId, buckets);"
        }
      ]
    }
  ]
}
\`\`\`

Respond ONLY with the JSON object, no additional text.`;

// The security rules (SEC-2), shared with the Aegis scanner through the rule
// packs (SD-2). After the stack section, before the task, identical for both
// agents. Only the two generation prompts carry it: the planner, ranking,
// review and test prompts are built elsewhere and never call this. The core
// pack always applies; a language pack applies for the stack's language or a
// planned file's extension.
function securitySection(stack: StackProfile, paths: readonly string[], rules: RuleSet): string {
  return `${buildSecurityRulesBlock(rules, { stackLanguage: stack?.language ?? null, paths })}\n\n`;
}

function taskSection(task: Task): string {
  const context = task.contextPack?.trim() ? `${task.contextPack.trim()}\n\n` : "";
  const style = task.styleGuide?.trim() ? `${task.styleGuide.trim()}\n\n` : "";
  return `${context}${style}## Task
**Title:** ${task.title}
${task.description ? `**Description:** ${task.description}` : ""}
${task.acceptanceCriteria ? `**Acceptance Criteria:**\n${task.acceptanceCriteria}` : ""}`;
}

/** Single-file generation prompt (Phase 1) — used when there is no change plan. */
export function buildPrompt(
  task: Task,
  codeContext: string,
  stack: StackProfile,
  rules: RuleSet = activeRuleSet(),
): string {
  // An M repository gets its own prompt (M-3a); every other stack takes the
  // path below, unchanged.
  if (isMProfile(stack)) return buildMPrompt(task, codeContext, stack, rules);
  // Stack-aware instruction block (language/framework/db/tests/package-manager
  // conventions + "don't introduce a new stack" guardrail). Comes FIRST so the
  // model anchors on the stack before reading the work item and code context.
  const stackSection = buildStackAwarePrompt(stack);

  return `You are an expert software engineer specializing in ${stack.language}.

${stackSection}${securitySection(stack, [], rules)}${taskSection(task)}

## Code Context
\`\`\`
${codeContext}
\`\`\`

${fileListSection(task)}## Stack Profile
\`\`\`json
${JSON.stringify(stack, null, 2)}
\`\`\`

${FILE_OP_OUTPUT_RULES}`;
}

/**
 * Plan-aware, multi-file generation prompt (Phase 2). Both agents receive the
 * SAME plan and compete on implementation quality. The plan lists which files to
 * touch; `planContext` carries the current content of the planned edit files and
 * a convention example per created file.
 */
export function buildPlanPrompt(
  task: Task,
  plan: ChangePlan,
  planContext: string,
  stack: StackProfile,
  rules: RuleSet = activeRuleSet(),
  related?: string | null,
): string {
  if (isMProfile(stack)) return buildMPlanPrompt(task, plan, planContext, stack, rules, related ?? null);
  const stackSection = buildStackAwarePrompt(stack);
  const planList = plan.files
    .map((f, i) => {
      const syms = f.symbols?.length ? ` (symbols: ${f.symbols.join(", ")})` : "";
      return `${i + 1}. [${f.op}] ${f.path} — ${f.rationale}${syms}`;
    })
    .join("\n");

  return `You are an expert software engineer specializing in ${stack.language}.

${stackSection}${securitySection(stack, plan.files.map((f) => f.path), rules)}${taskSection(task)}

## Change plan — implement EVERY file below
${planList}
${plan.notes ? `\nPlanner notes: ${plan.notes}` : ""}

## Current contents of the planned files
The blocks below are the CURRENT source. For an \`edit\`, your \`search\` text must match this content exactly. A \`--- create <path> ---\` block, when present, is a nearby sibling shown only as a convention example — do not edit it.
\`\`\`
${planContext}
\`\`\`

${fileListSection(task)}## Stack Profile
\`\`\`json
${JSON.stringify(stack, null, 2)}
\`\`\`

## Rules for this multi-file change
- **Implement every file in the plan.** Do not skip a file because it seems minor.
- **Names must agree across files.** If the controller calls \`EndorseAsync\`, the interface declares \`EndorseAsync\` and the implementation defines it. Method names, parameter lists, type names, routes, and DTO shapes must line up across all files in the change.
- You may add a file that is **not** in the plan only if it is genuinely required for the change to compile or work — include a \`"deviationReason": "<why>"\` on that file. **Never remove or skip a planned file.**

${FILE_OP_OUTPUT_RULES}`;
}

// ---------------------------------------------------------------------------
// M (M-3a). Written for M from the start, so no wording of another stack
// reaches an M prompt; the shared pieces are the task section, the file list
// and the security rules block, which no stack's wording is in.
// ---------------------------------------------------------------------------

function mHead(stack: StackProfile, paths: readonly string[], rules: RuleSet): string {
  return `${M_PERSONA}

${M_BEHAVIOUR}
${mStackSection(stack)}
${M_RULE_BLOCK}

${securitySection(stack, paths, rules)}`;
}

/** The single-routine generation prompt for M, used when there is no plan. */
export function buildMPrompt(task: Task, codeContext: string, stack: StackProfile, rules: RuleSet = activeRuleSet()): string {
  return `${mHead(stack, [], rules)}${taskSection(task)}

## Routine context
\`\`\`
${codeContext}
\`\`\`

${fileListSection(task)}## Repository
${describeMStack(stack)}

${M_OUTPUT_RULES}`;
}

/**
 * The plan-aware generation prompt for M. `related` is the block of called
 * labels and calling lines (mGen/context.ts), already wrapped as untrusted,
 * or null.
 */
export function buildMPlanPrompt(
  task: Task,
  plan: ChangePlan,
  planContext: string,
  stack: StackProfile,
  rules: RuleSet = activeRuleSet(),
  related: string | null = null,
): string {
  const planList = plan.files
    .map((f, i) => {
      const labels = f.symbols?.length ? ` (labels: ${f.symbols.join(", ")})` : "";
      return `${i + 1}. [${f.op}] ${f.path}: ${f.rationale}${labels}`;
    })
    .join("\n");
  const relatedSection = related?.trim() ? `${M_RELATED_HEADING}\n${related.trim()}\n\n` : "";
  return `${mHead(stack, plan.files.map((f) => f.path), rules)}${taskSection(task)}

## Change plan: implement EVERY routine below
${planList}
${plan.notes ? `\nPlanner notes: ${plan.notes}` : ""}

## Current contents of the planned routines
The blocks below are the CURRENT routines, in full. For an \`edit\`, your \`search\` text must match this content exactly. A \`--- create <path> ---\` block, when present, is a routine of the same package shown only as an example of its conventions; do not edit it.
\`\`\`
${planContext}
\`\`\`

${relatedSection}${fileListSection(task)}## Repository
${describeMStack(stack)}

${M_PLAN_RULES}

${M_OUTPUT_RULES}`;
}
