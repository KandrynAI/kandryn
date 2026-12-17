# M routine reader (`services/mIndex/`)

A pure module that reads the text of one M (MUMPS) routine and returns its
structure. Nothing imports it yet; the routine index will stand on it. It
follows sections Q5, Q6 and Q14 of
`docs/investigations/2026-12-14-mumps-vista-pr0.md`, which recommended writing
our own small line tokenizer rather than adopting an outside parser.

| File | What it is |
|---|---|
| `readRoutine.ts` | `readRoutine(text, fileName)`: the one entry point |
| `lexer.ts` | Line and expression tokenizer, command abbreviations |
| `types.ts` | The output shape and its keys |
| `readRoutine.test.ts` | Unit tests on samples written for this folder |
| `measure.ts` | Totals over a folder of routines; not part of the test run |

## Rules it keeps

- Never executes, imports or evaluates what it reads; never touches the
  network or the file system (only `measure.ts` reads files, and it is a
  script, not part of the module).
- Never throws. Bad input returns `{status: "not_m_routine", reason}` and
  nothing else. Reasons: `empty`, `binary`, `no_routine_header` (line 1 is not
  `NAME<line start>;...`), `not_m_line_form` (more than 10% of lines are
  neither `<line start>...` nor `LABEL...`), `reader_error`.
- Deterministic: the same text and file name give the same object.
- No VistA source, standards text or third-party parser is in this folder.
  Every test sample was written here.

## Output

The top level is not specific to M: `unit`, `entryPoints`, `callEdges`,
`dataRefs`, `unresolved` and `lines`, each with a key built from names. What
only M has sits under `m` (line 2 header, do-not-modify, compiled, test
routine, FileMan calls, naked-reference lines, stopped lines).

| Key | Form |
|---|---|
| unit | `m:routine:<ROUTINE>` |
| entry point | `m:entry:<LABEL>^<ROUTINE>` |
| call edge | `m:call:<FROM LABEL>^<ROUTINE>><TO LABEL>^<TO ROUTINE>` |
| global | `m:global:<NAME>` |
| FileMan file | `m:file:<NUMBER>` |

`DO ^RTN` enters line 1, whose label is by convention the routine name, so
its target key is `m:entry:RTN^RTN` (the edge keeps `toLabel: null`). An edge
key names a pair, not an occurrence; occurrences differ by `line`. Local calls
(`DO TAG`, `$$TAG`) are edges too, marked `local: true`.

Globals are recorded per occurrence, by name only, with `access`:
`set` (a SET or MERGE target, including `$PIECE`/`$EXTRACT` targets and
`$INCREMENT`), `kill`, `lock`, `read`, or `null` when reading does not make it
clear (`$NAME`, Z commands, a command the reader does not know).

A FileMan call is a call into a `DI*` or `DD*` routine. Its file number is
kept only when written literally: as the first actual parameter (`200`,
`"52.41"`), or for a classic `^DIC`/`^DIE`/`^DIQ` call, a `DIC=`/`DIE=`
numeric literal set earlier on the same line.

`doNotModify` and `compiled` read the comments of the first 12 lines.
"Compiled" counts only as "compiled from/by"; generator notices such as
"automatically generated" and "GENERATED FROM ... TEMPLATE" count. A test
routine is one that calls `%ut`, `%ut1` or `XTMUNIT`.

## What it cannot extract, and how each case is marked

| Case | How it is marked |
|---|---|
| Indirection (`D @X`, `S @Y=1`, `W @IOF`, `TAG^@RTN`, `$$@X`) | an `unresolved` entry, reason `indirection`, note "cannot be resolved by reading"; no call is guessed |
| XECUTE (the string or global it runs) | `unresolved`, reason `xecute`; globals named in the argument are still recorded as reads |
| A naked reference `^(...)` | its line in `m.nakedReferenceLines`; no global name is guessed |
| A line that stops being M (for example ObjectScript braces) | its line in `m.stoppedLines`; the rest of the line is not read |
| `TAG+n^RTN` | an edge to `TAG` with `offset: true`; the line it lands on is not computed |
| A routine named in a string (`ZTRTN="EN^RTN"`, a `D` inside an XECUTE string) | not a call; not recorded |
| `$TEXT(TAG^RTN)` | neither a call nor a global; not recorded |
| A FileMan file passed in a variable | the call is recorded with `fileNumber: null` |
| Code stored in globals | out of reach; the reader sees one routine's text |
| Whether a global access is a set, kill or read inside an unknown or Z command | `access: null` |

## Measurement

```bash
cd artifacts/api-server
npx tsx src/services/mIndex/measure.ts <folder of .m files outside this repository>
```

It prints totals only. Run on 2026-12-17 over a scratch checkout of public
VistA-M at `b7aecb9` (Order Entry Results Reporting, Scheduling, Outpatient
Pharmacy, Toolkit, RPC Broker; the recipe is in
`docs/measurement/m-v1/README.md`), outside this repository:

| Measure | This reader | Investigation (Q6, Answer) |
|---|---|---|
| Routines read (not M) | 3,321 (0) | 3,321 |
| Lines | 406,965 | 406,965 |
| Labels (with a formal list) | 36,609 (11,500) | 36,609 (11,500) |
| `^NAME` references: routine calls + globals | 48,782 + 57,748 = 106,530 | 106,889 |
| Extrinsic calls naming a routine | 18,139 | 18,139 |
| Global references | 57,748 | 57,731 |
| Lines with indirection | 9,494 (2.33%) | 9,494 (about 2.3%) |
| Lines with XECUTE | 1,389 | 1,935 |
| FileMan calls (with a literal file number) | 11,038 (3,969) | 10,255 (3,625) |
| Do not modify | 154 (63 in Order Entry) | 18 in Order Entry |
| Compiled | 58 (38 in Order Entry) | 272 in Order Entry |

Where the numbers differ:

- **106,889** counted every `^NAME` in code outside strings and comments with a
  regular expression: globals and routine references together, not calls
  alone. The reader's routine calls plus globals is 106,530; the remaining 355
  are routine names inside `$TEXT(...)` (347) and after indirection (8), which
  are not calls.
- **XECUTE 1,935** was a pattern match that also caught a local variable named
  `X` after a command (`N X S X=...`, `R X:DTIME`). The reader counts lines
  where XECUTE is actually the command.
- **FileMan 10,255 / 3,625**: the investigation did not record its definition
  and it could not be reproduced. The reader counts every call into a `DI*`
  or `DD*` routine, and adds classic calls whose file is set on the same line.
- **Do not modify 18**: 60 Order Entry routines carry the notice on line 3
  itself (checked with `grep`), 63 within the first 12 lines.
- **Compiled 272** is the count of `OCX*` routine names, which includes the
  order-check compiler itself. Only the 38 `OCXOZ*` routines carry the
  generator's warning; the reader goes by the notice, not the name.

## Comments, the finder and the catalog (M-2c)

**Comment text.** The reader also returns, per routine, the comment-only
lines at the top before the first line of code (`comments.header`, line 1
excluded, at most the first 60 lines), and the comment on each line that
carries a label (`comments.byLabel`, tied to that label). Comments only:
`;;` lines are data and are skipped, separators with fewer than two letters
are skipped, and a comment that reads as code (`S X=$$TOTAL^...`,
`D LOG^...`, `TAG^RTN(...)`) is dropped whole (`commentLooksLikeCode`). A
trailing comment on a line of code is never kept. Each comment is cut at 240
characters; `unitRecord` stores them as `header_comment` and
`label_comments` (0073) capped at 1,500 characters together, counted in the
stored form, which a database CHECK repeats.

**Finder** (`finder.ts`, pure, no model). Routines are scored with BM25 over
description (twice) and comments, plus label readings, label comments, global
names and FileMan file numbers written in the ticket. Packages are ranked
first: a package named in the ticket, a prefix, a file number it owns, its
combined text (how many of its routines use each word, normalised by size
against the average package, so a large package cannot win on size), and its
three best routines. Routines in the three leading packages are lifted
(×1.6, ×1.35, ×1.2). Then one step out: callees and callers of the five best,
and every caller of a matched label (`calls_label`), each with its reason.
With owned packages set (`projects.vista_owned`, M pack only), only owned
routines are scored; an outside routine comes in only as a callee of an owned
match or a caller of a matched owned label, marked `outsideOwned`.

**Catalog** (`catalog.ts`). The finder's results first, in full, from any
package. What is left of 30,000 tokens is split 50, 30 and 20 percent across
the three leading packages (renormalised when there are fewer), and room a
package does not use passes to the next (M-2d). Inside a package the most
relevant routines are shown in full (description, entry points with
parameters and comments) and the rest as bare file names, one line per
folder, so a whole package fits; only when even the names do not fit are the
least relevant left out. It reaches the planner only through
`catalogPromptBlock` (`<untrusted>`, escaped); `catalog.guard.test.ts` holds
that.

**Housekeeping.** After a build, and once per dispatcher tick, older finished
builds are removed in batches of 2,000 rows (40,000 per call), keeping the
latest usable build, the latest finished build and anything queued or
running.

Measured 2026-12-17 on VistA-M `b7aecb9` (33,951 routines), 42 tasks with an
expected routine, title and description only:

| Row | top 5 | top 10 | top 20 | package first | package top 3 | catalog |
|---|---|---|---|---|---|---|
| a. M-2a | 6 | 9 | 12 | 12 | 21 | |
| b. comments and signals | 13 | 14 | 19 | 26 | 34 | |
| c. + package first | 14 | 16 | 20 | 26 | 34 | 33 |
| d. + owned (four packages) | 18 | 19 | 22 | 34 | 41 | 36 |
| e. owned (own package only) | 19 | 21 | 24 | 42 | 42 | 39 |

M-2d (budget split, bare names) changed only the catalog column: c 33 to 34,
d 36 to 38, e 39 to 39. Catalog size in tokens: c 29,151 to 30,000 (median
29,997); d 29,992 to 30,000; e 16,868 to 30,000. Two of the remaining misses
are routines the task creates (M1-E03 `SDKIOSK1`, M1-E06 `PSOSUSL1`), so no
catalog can hold them; the rest sit in a package outside the leading three.

Row a's package columns are the packages of its top 20 in order of first
appearance (M-2a ranked no packages). Full index: 85.9 MB with indexes
(71.1 MB before), built in 28 s locally, finder view loaded in about 2 s.
