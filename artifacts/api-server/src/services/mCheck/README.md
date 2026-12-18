# M standards checker (`services/mCheck/`)

A pure module that checks the text of one M (MUMPS) routine against the VA M
programming standard and returns findings per line. Since M-4 it runs on every
routine an M run applies, through `services/mGen/standardsChecks.ts`, the only
file that imports it (`standardsChecks.guard.test.ts`); see there for what is
stored and shown. It
follows sections Q5 and Q14 of
`docs/investigations/2026-12-14-mumps-vista-pr0.md` and stands on the routine
reader in `services/mIndex/` (the line tokenizer, and do-not-modify and
compiled detection). It imports nothing else from the app.

| File | What it is |
|---|---|
| `checkRoutine.ts` | `checkRoutine({text, fileName, beforeText?})`: the one entry point |
| `rules.ts` | `M_RULES`: the rule list as data (id, description, section, reference, severity, scope) |
| `detectors.ts` | One detector per rule id, returning line numbers |
| `text.ts` | Line splitting, comment start, top-level splits, quote and parenthesis balance |
| `checkRoutine.test.ts` | A tripping sample and a near miss for every rule, plus new versus existing, ordering, determinism and bad input |
| `measure.ts` | Totals by rule over a folder of routines; not part of the test run |

## Rules it keeps

- Never executes, imports or evaluates what it reads, and never touches the
  network or the file system (only `measure.ts` reads files, and it is a
  script).
- Never throws. Anything unexpected returns `status: "not_checked"` with no
  findings and the summary "These text checks could not run on this file."
- Deterministic: findings are sorted by line, then by the rule list's order.
- **Never says a routine is compliant.** A clean result reads "No problems
  found by these text checks."
- No VistA source, standards text or VA checker message text is in this
  folder. Every description and test sample was written here. The VA
  checker's message number is kept as `reference` only.

## Output

Each finding has `line`, `ruleId`, `description`, `section` (of the standard,
or null), `reference` (the VA checker's message number, or null), `severity`
(`fatal`, `standard`, `warning`, `refuse`) and `origin`. The result also has
counts by severity and by origin, and a one-line `summary`.

## New in this change, or already in the file

With `beforeText`, every finding is marked `"new in this change"` or
`"already in the file"`, by the rule's `scope`:

| Scope | Already in the file when |
|---|---|
| `line` | the same rule fires on a before line with identical text; each before line is matched once, so a pasted copy of a bad line is new |
| `routine` | the same rule fired on the before text at all (the size limits) |
| `change` | never: the finding is about the edit (a changed build piece, an edit to a protected routine) |

A line-scope finding whose text is unchanged but whose cause moved (for
example a dot-depth jump caused by a new line above it) reads as already in
the file. Without `beforeText`, `origin` is null.

## Adding a rule

Add a row to `M_RULES` and a detector of the same id to `DETECTORS`. The
engine reads both and needs no change; a test fails when the two lists
disagree, and another when a rule has no tripping sample.

## Choices worth knowing

- Reference numbers follow the investigation's Q14 table, which lists several
  numbers per row; the split between the rules of one row was made here and
  was not re-read against the VA checker. Four rules have no number: label
  length, the build piece, address literals and edits to protected routines.
- Line 1 form: name, no parameter list, line start, then a comment with at
  least two pieces, a later one holding a digit (the date). The dash between
  author and description is not required: about 250 of the 3,321 sampled routines
  leave it out.
- Line 2 patch list: an empty patch piece passes (a routine never patched);
  anything else must sit between double asterisks.
- Routine size counts one character per line end; code size leaves out
  comments and line ends.
- HALT is `HALT`, or `H` with no argument; `H` with an argument is HANG.
- Address literal is any four dot-separated numbers up to 255, except on
  line 2, after a version word (`v`, `ver`, `version`, `release`, `build`),
  or with a zero-led part (`2.0.1.05`), which keeps four-part version numbers
  out (M-4).

## What it cannot check

- Full M syntax: a line the tokenizer stops reading (`stoppedLines` in the
  reader) is checked only as far as it was read.
- Anything behind indirection or XECUTE, and vendor calls made through a
  variable.
- Whether a called label exists in another routine (needs the routine index).
- NEW coverage of locals, variable naming, namespacing, `^TMP`/`^XTMP`
  hygiene, naked references, direct sets into another package's globals,
  ICR documentation, and the error-trap convention.
- Whether a dot block follows an argumentless DO; only a jump of more than
  one level is caught.
- Whether a routine is compiled or protected beyond what its first lines say.

## Measurement

```bash
cd artifacts/api-server
npx tsx src/services/mCheck/measure.ts <folder of .m files outside this repository>
```

It prints totals by rule only. Run on 2026-12-17 over a scratch checkout of
public VistA-M at `b7aecb9` (Order Entry Results Reporting, Scheduling,
Outpatient Pharmacy, Toolkit, RPC Broker; 3,321 routines; the recipe is in
`docs/measurement/m-v1/README.md`), outside this repository, in about 5
seconds:

| Rule | Findings (routines) | Investigation |
|---|---|---|
| trailing_blank | 2,453 (910) | 2,453 lines |
| line1_form | 107 (107) | 108 of 3,321 routines |
| line_too_long | 7 (5) | 7 lines |
| lowercase_command | 382 (11) | |
| address_literal | 40 (19) | |
| set_percent_global | 24 (8) | |
| vendor_function | 27 (11) | |
| close_command | 19 (4) | |
| lock_no_timeout | 17 (10) | |
| line1_name_file | 14 (14) | |
| lock_not_incremental | 13 (7) | |
| open_command | 12 (5) | |
| vendor_command | 12 (6) | |
| empty_line | 10 (9) | |
| line2_form | 95 (95) | |
| halt_command, job_command | 4 (4) each | |
| label_offset | 3 (1) | |
| line2_patch_list, read_no_timeout | 2 (2) each | |
| routine_code_size, extended_reference, unbalanced_parentheses | 1 (1) each | |
| every other rule | 0 | |

2,235 routines had no findings.
