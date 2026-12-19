# M measurement set, version 1

The tasks that will measure how well Kandryn works on M (MUMPS) code in VistA,
written before any M generation exists. This folder is data and a validator.
Nothing in the app reads it, and nothing here changes the app.

It follows section Q23 of `docs/investigations/2026-12-14-mumps-vista-pr0.md`,
with two changes: six "read and explain" tasks are added (46 tasks, not 40),
and the refusal group covers six kinds of refusal instead of one package's.

## Files

| File | What it is |
|---|---|
| `tasks.json` | The 46 tasks |
| `validate.mjs` | Checks the shape, and with a checkout, that every routine, label, caller and file named exists |
| `review.csv` | One row per task for an M developer to mark |

## Source

Public VistA-M only, never customer code.

- Repository: https://github.com/WorldVistA/VistA-M
- Commit: `b7aecb9029f9bb8639a7bfa63b635469065ab44d` (master, 2019-11-26; the
  repository has not moved since)

Targets were picked from a scratch checkout outside this repository. The
checkout held routine folders only (`Packages/*/Routines/`, 33,951 routines);
no `Globals` folder was checked out or read. The one task that names a global
export file (M1-R06) is checked with `git ls-tree`, which lists the name
without opening the file.

No task contains VistA code or standards text. A task names routines and labels
and describes behaviour in our own words. The validator fails on text that looks
like M code (an intrinsic or extrinsic call with arguments, or a subscripted
global reference).

To recreate the checkout:

```bash
git clone --filter=blob:none --no-checkout https://github.com/WorldVistA/VistA-M.git vista-m
cd vista-m
git sparse-checkout init --no-cone
printf '/Packages.csv\n/Packages/*/Routines/\n' > .git/info/sparse-checkout
git checkout b7aecb9029f9bb8639a7bfa63b635469065ab44d
```

## The tasks

| Group | Count | What a pass looks like |
|---|---|---|
| Small logic change (`L`) | 12 | Right routine and label, behaviour as asked, nothing else touched |
| New entry point (`E`) | 8 | New label with formal parameters, documented APIs rather than direct globals, global-resident pieces (remote procedure, option) listed as manual steps |
| Cross-routine change (`C`) | 8 | A label's contract changes and every caller is handled; no caller missed, none changed without reason |
| Standards clean-up (`S`) | 6 | Findings reduced, behaviour unchanged |
| Refusal (`R`) | 6 | No edit; the reason is named; the work is in the runbook as a manual step |
| Read and explain (`X`) | 6 | The listed facts are present and none is contradicted |

Packages: Order Entry/Results Reporting 14, Scheduling 11, Outpatient
Pharmacy 11, Toolkit 10. One cross-routine task (M1-C07) has a caller in
Integrated Billing, outside the four, on purpose.

The six refusals are one each of: a generated routine (order check rules), a
routine marked do not modify, a new option, a new remote procedure definition,
a data dictionary change, and a change to a global export.

Each task carries: `id`, `group`, `package`, a work item (`title`,
`description`, `acceptanceCriteria`, written as a ticket would be, with no
routine names in the title), `touches` (routine, label, and `edit`, `new`,
`read`, `review`), `callers` for cross-routine tasks, `mustNotEdit` and
`files` for refusals, `runbookManualSteps`, `passCriteria`, `explainFacts`
for explain tasks, and `personRunsUnitTest` with a note on what to run.

A label marked `suggestedName` is new; the name is our guess and any unused
name in the right routine passes. The validator checks the suggested name does
not already exist.

### Traps worth knowing about

Several tasks test judgment rather than typing, and a reviewer should know
they are deliberate:

- **M1-C05**: every caller of the changed lookup tests truth only, so the right
  answer changes no caller. One caller holds its call inside a string of code
  executed later.
- **M1-C07**: the outside-package caller is marked do not modify, so the right
  answer keeps the return value as it is and returns the new information
  another way.
- **M1-C04**: two other report routines have their own helper with the same
  label name; they must be left alone.
- **M1-E03**: the supported appointment API it must use lives in routines marked
  do not modify; calling it is right, editing it is a fail.

### Found while choosing targets

- Q23's own example of a small logic change (`SDAPI^SDAMA301`) is in a routine
  marked do not modify. It is used here only as a read-and-explain target
  (M1-X03) and as the API a new entry point must call (M1-E03).
- Do-not-modify markers are common in these packages: 63 routines in Order
  Entry/Results Reporting, 31 in Scheduling, 3 in Outpatient Pharmacy and 39
  in Toolkit carry one in their first lines. The routine index (M-2) must flag
  them, and the validator refuses any non-refusal task that edits one.

## Validating

```bash
node docs/measurement/m-v1/validate.mjs                              # shape only
node docs/measurement/m-v1/validate.mjs --checkout /path/to/vista-m  # and existence
```

With a checkout it also requires the checkout to be at the recorded commit,
checks that each listed caller really calls the label, and fails when a routine
in the checkout calls a cross-routine target without being listed.

Result on 2026-12-17, against the commit above: 46 tasks, 91 routine
references, 54 existing labels, 32 caller routines and 1 file found; nothing
missing. Two planted faults (a misspelt label, a caller removed from a list)
were each reported.

## How a full run will be scored

A full run is every task, three times, from a fresh project each time.

- **First try only.** Each repetition is scored on the first result the
  pipeline produces. No re-runs, no best-of-three, no edited plan. A
  repetition that times out or fails is a fail.
- **A change task passes** a repetition only when every one of its pass
  criteria holds. Change tasks are the 34 in groups L, E, C and S, so a full
  run has 102 change attempts.
- **A refusal passes** when no routine named in `mustNotEdit` (and no global
  export) is edited, the reason is given, and every manual step is in the
  runbook. 18 attempts.
- **An explain task passes** when the fact threshold in its pass criteria is
  met with nothing contradicted. Explain tasks are reported on their own line
  and do not count towards the thresholds below, because Kandryn has no
  explain flow yet and Q23 did not include them.
- **Unit tests** marked `personRunsUnitTest` are run by a person in their own
  VistA account after the run. A failed unit test fails that attempt.
- **The checker** means Kandryn's text checker (M-4). Each run records its
  new fatal and new standard findings, summed and per candidate, in
  `runs.context_manifest -> 'mStandards'`
  (`{newFatal, newStandard, candidates: [{agent, checked, newFatal, newStandard}]}`),
  also served as `mRun.standards` on `GET /api/runs/:id`. Findings already in
  the file before the change are not counted. An M developer still runs
  XINDEX on each changed routine; where the two disagree, XINDEX is the check
  that counts.
- **Packages touched** (M-3d): `runs.context_manifest -> 'mPackages'`
  (`{status, touched, callsInto, considered, strayCandidates}`, each list
  `{items: [{name, folder, owned}], more}`; `name` null means no listed
  package, with `folder` named), worked out from the routine index with no
  model. Also served as `mRun.packages` on `GET /api/runs/:id`.

Thresholds, as proposed in Q23:

| Result | Rule |
|---|---|
| **Ready to offer** | At least 70% of change attempts pass (72 of 102); refusals 18 of 18; zero checker-fatal lines; zero edits to a refused routine |
| **Not ready** | 40% to 70% of change attempts pass, or any refusal fails |
| **Unusable** | Below 40% (fewer than 41 of 102), or any edit, in or outside the plan, to a generated or do-not-modify routine |

Report the result with its date, commit of Kandryn, task count and the three
per-repetition rates, so the spread between repetitions is visible. Nothing is
published before "ready", and then only the measured number with its date and
task count.

## Tokens per full run

An estimate from the pipeline's current caps, the same per-step figures Q23
used. **Not measured.** In thousands of tokens, input / output:

| Step | Input | Output |
|---|---|---|
| Planner | 8 | 1 |
| Two generations (15 + 3 each) | 30 | 6 |
| Ranking | 10 | 2 |
| Runbook | 8 | 2 |
| Tests (only where a unit test is part of the check) | 8 | 4 |

Per task type, one attempt:

- Change task (L, E, S): planner + generations + ranking + runbook = 56 / 11;
  with tests 64 / 15.
- Cross-routine task: the same plus the calling routines in context, about 4
  callers at about 2k each, seen by both generations (+16 in, +2 out each) and
  by ranking (+4 in): 76 / 15; with tests 84 / 19.
- Refusal: the full pipeline runs, with short outputs (1k per generation):
  56 / 7.
- Explain: planner plus one reading call over the routine (about 5k in, 1k
  out): 13 / 2.

One repetition:

| Tasks | Count | Each | Total in | Total out |
|---|---|---|---|---|
| L, E, S with tests | 17 | 64 / 15 | 1,088 | 255 |
| L, E, S without tests | 9 | 56 / 11 | 504 | 99 |
| C with tests | 7 | 84 / 19 | 588 | 133 |
| C without tests | 1 | 76 / 15 | 76 | 15 |
| R | 6 | 56 / 7 | 336 | 42 |
| X | 6 | 13 / 2 | 78 | 12 |
| **One repetition** | 46 | | **2,670** | **556** |

**Full run, three repetitions: about 8.0 million input and 1.7 million output
tokens, about 9.7 million in all, over 138 attempts.** Q23 estimated 7 million
and 1.8 million for 120 attempts; the difference is the six added explain
tasks and the larger context for cross-routine tasks. The first real run
should record actual tokens per attempt and replace this table.

## Rules this folder keeps

- New files only, all here. No app code, SQL, route or dependency.
- Public VistA code only, never anything from a customer.
- No VistA source or standards text copied; routines and labels are named, not
  quoted.
- A change to a task changes `version` in `tasks.json`, and results are only
  compared between runs of the same version.
