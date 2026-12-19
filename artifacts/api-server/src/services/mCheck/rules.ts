/**
 * The M standards checker's rules, as data. Each row says what a finding
 * means; how it is found is the detector of the same id in `detectors.ts`.
 * Adding a rule is a row here plus a detector there; the engine in
 * `checkRoutine.ts` reads both and needs no change.
 *
 * Descriptions are our own words. `section` is the section of the VA M
 * programming standard the rule follows, as rebuilt in section Q5 of
 * docs/investigations/2026-12-14-mumps-vista-pr0.md (null where the standard
 * has no section for it). `reference` is the VA checker's message number
 * from that document's Q14 table, kept as a reference number only (null
 * where the table gives none).
 *
 * `scope` decides how a finding is compared with the text before the change:
 *   line     the same rule on a line with the same text before is "already in the file"
 *   routine  the same rule anywhere before is "already in the file"
 *   change   the finding is about the edit itself, so it is always "new in this change"
 */

export type MSeverity = "fatal" | "standard" | "warning" | "refuse";

export type MRuleScope = "line" | "routine" | "change";

export interface MRule {
  id: string;
  description: string;
  section: string | null;
  reference: number | null;
  severity: MSeverity;
  scope: MRuleScope;
}

export const M_RULES: readonly MRule[] = [
  // Lines 1 and 2
  { id: "line1_form", description: "The first line should be the routine name with no parameters, a line start, then a comment holding the author and description, then a date.", section: "2.2.1", reference: 62, severity: "standard", scope: "line" },
  { id: "line1_name_file", description: "The routine name on the first line differs from the name the file stands for.", section: "2.2.1", reference: 17, severity: "standard", scope: "line" },
  { id: "line2_form", description: "The second line should be a line start and a double-semicolon comment giving version, package, patches and date.", section: "2.2.2", reference: 44, severity: "standard", scope: "line" },
  { id: "line2_patch_list", description: "The patch piece of the second line is neither empty nor a list between double asterisks.", section: "2.2.2", reference: 56, severity: "standard", scope: "line" },
  { id: "line2_build_changed", description: "The build piece of the second line was changed; it is set by the release tooling and never edited by hand.", section: "2.2.2", reference: null, severity: "standard", scope: "change" },

  // Size and shape of the text
  { id: "routine_size", description: "The routine is longer than 20,000 characters in total.", section: "2.2.7", reference: 35, severity: "standard", scope: "routine" },
  { id: "routine_code_size", description: "The routine holds more than 15,000 characters of code, comments not counted.", section: "2.2.7", reference: 58, severity: "standard", scope: "routine" },
  { id: "line_too_long", description: "The line is longer than 245 characters.", section: "2.2.5", reference: 19, severity: "standard", scope: "line" },
  { id: "line_bad_character", description: "The line holds a character outside printable ASCII (codes 32 to 126), such as a tab or a control character.", section: "2.2.5", reference: 18, severity: "standard", scope: "line" },
  { id: "trailing_blank", description: "The line ends in a space or tab.", section: "2.2.5", reference: 13, severity: "warning", scope: "line" },
  { id: "empty_line", description: "The line has no label, no command and no comment.", section: "2.2.5", reference: 42, severity: "warning", scope: "line" },

  // Labels
  { id: "label_invalid", description: "The line starts with something that is neither a valid label nor a line start.", section: "2.2.4", reference: 37, severity: "fatal", scope: "line" },
  { id: "label_too_long", description: "The label is longer than 16 characters.", section: "2.2.4", reference: null, severity: "standard", scope: "line" },
  { id: "label_duplicate", description: "The label is already defined earlier in this routine.", section: "2.2.4", reference: 15, severity: "fatal", scope: "line" },
  { id: "label_offset", description: "A DO, GOTO or JOB names a label plus a line offset; offsets are allowed only inside $TEXT.", section: "2.2.4", reference: 30, severity: "standard", scope: "line" },

  // Commands
  { id: "lowercase_command", description: "A command is written in lowercase.", section: "2.4", reference: 47, severity: "standard", scope: "line" },
  { id: "kill_argumentless", description: "KILL is used with no argument, which removes every local variable.", section: "2.4", reference: 23, severity: "standard", scope: "line" },
  { id: "kill_exclusive", description: "KILL is used with a parenthesised list, which removes every local variable except those named.", section: "2.4", reference: 22, severity: "standard", scope: "line" },
  { id: "new_argumentless", description: "NEW is used with no argument, which hides every local variable.", section: "2.4", reference: 26, severity: "standard", scope: "line" },
  { id: "new_exclusive", description: "NEW is used with a parenthesised list, which hides every local variable except those named.", section: "2.4", reference: 26, severity: "standard", scope: "line" },
  { id: "kill_whole_global", description: "KILL removes a whole global, with no subscript.", section: "2.3.2", reference: 24, severity: "standard", scope: "line" },
  { id: "vendor_function", description: "An implementation-specific function or special variable ($Z..., $VIEW) is used instead of a Kernel call.", section: "2.3.3, 2.5", reference: 28, severity: "standard", scope: "line" },
  { id: "vendor_command", description: "An implementation-specific Z command is used.", section: "2.4", reference: 31, severity: "standard", scope: "line" },
  { id: "view_command", description: "VIEW is used.", section: "2.4", reference: 20, severity: "standard", scope: "line" },
  { id: "break_command", description: "BREAK is used.", section: "2.4", reference: 25, severity: "standard", scope: "line" },
  { id: "open_command", description: "OPEN is used directly instead of through Kernel device handling.", section: "2.4", reference: 34, severity: "standard", scope: "line" },
  { id: "close_command", description: "CLOSE is used directly instead of through Kernel device handling.", section: "2.4", reference: 29, severity: "standard", scope: "line" },
  { id: "halt_command", description: "HALT is used directly instead of the Kernel sign-off call.", section: "2.4", reference: 32, severity: "standard", scope: "line" },
  { id: "job_command", description: "JOB is used directly instead of queuing the work through TaskMan.", section: "2.4", reference: 36, severity: "standard", scope: "line" },
  { id: "read_no_timeout", description: "READ waits for input with no timeout.", section: "2.4", reference: 33, severity: "standard", scope: "line" },
  { id: "lock_no_timeout", description: "LOCK has no timeout, so it can wait for ever.", section: "2.4", reference: 60, severity: "standard", scope: "line" },
  { id: "lock_not_incremental", description: "LOCK is not incremental (no + or -), so it releases every lock already held.", section: "2.4", reference: 61, severity: "standard", scope: "line" },

  // Globals
  { id: "extended_reference", description: "A global is referenced in another namespace or environment (^[...] or ^|...|).", section: "2.2.13", reference: 50, severity: "standard", scope: "line" },
  { id: "global_direct_write", description: "New direct write to a global: a SET, MERGE or KILL of a global that is not job-keyed scratch storage (^TMP or ^UTILITY subscripted by $J).", section: "2.3.2", reference: null, severity: "standard", scope: "change" },
  { id: "set_percent_global", description: "A SET or MERGE writes to a global whose name starts with %.", section: "2.3.2", reference: 45, severity: "standard", scope: "line" },

  // Line structure
  { id: "unbalanced_parentheses", description: "The parentheses on this line do not pair up.", section: null, reference: 5, severity: "fatal", scope: "line" },
  { id: "unbalanced_quotes", description: "A string on this line is not closed.", section: null, reference: 6, severity: "fatal", scope: "line" },
  { id: "dot_depth_jump", description: "The dot-block depth rises by more than one level from the line before.", section: null, reference: 51, severity: "fatal", scope: "line" },
  { id: "address_literal", description: "The line holds what looks like a network address written into the code.", section: "2.2.16", reference: null, severity: "standard", scope: "line" },

  // Routines that must not be edited
  { id: "edit_protected_routine", description: "This routine is marked as not to be modified, or as generated output, and the change edits it.", section: "2.2.3", reference: null, severity: "refuse", scope: "change" },
];
