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
