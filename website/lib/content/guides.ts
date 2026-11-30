import { CLAIMS_CLOCK, CLAIMS_RULE, countedDays, elapsedDays } from '@/lib/examples/claimsClock';
import { HHS_RULE, waitFromAuthorization, waitFromReferral } from '@/lib/examples/hhsWait';

/**
 * The three guides, and the index the cards read.
 *
 * Why the data lives here and the prose lives in the page files: each guide
 * has a different shape, because each answers a different kind of question.
 * One is a set of tests to run against a draft, one is a set of questions to
 * ask about a candidate, one is a sequence of configuration steps. Forcing
 * them onto a shared template, the way the industry pages share one, would
 * be wrong: the industry pages share a template because the argument is the
 * same every time, and here it is not.
 *
 * What is shared is the part the /resources cards, the header menu and the
 * sitemap all need, which is the index below. The counts on the cards are
 * read from the arrays rather than written down, so a card cannot come to
 * disagree with the page it points at. That is the whole reason the spines
 * are here and not inline in the pages.
 *
 * Every number in these strings comes from `lib/examples/`, per the same rule
 * the rest of the site follows.
 */

export interface GuideMeta {
  slug: string;
  /** Card title, menu label and breadcrumb leaf. */
  label: string;
  kicker: string;
  h1: string;
  lead: string;
  metaTitle: string;
  metaDescription: string;
  /** The card body on /resources. */
  card: string;
  /** What the guide enumerates, for the card cue. The number is derived. */
  countLabel: string;
  count: number;
}

// ---------------------------------------------------------------------------
// Guide 1: acceptance criteria
// ---------------------------------------------------------------------------

export interface AcTest {
  test: string;
  why: string;
  weak: string;
  strong: string;
}

const CLOCK_SENTENCE =
  `A claim with ${CLAIMS_CLOCK[0].days} days in review, ${CLAIMS_CLOCK[1].days} waiting for documents and ` +
  `${CLAIMS_CLOCK[2].days} more in review shows ${countedDays()} review days across ${elapsedDays()} elapsed days.`;

export const AC_TESTS: AcTest[] = [
  {
    test: 'Does it name the rule, or only the outcome?',
    why:
      'A run reads the work item\'s title, description and acceptance criteria. The story and epic above it arrive as background. Passages retrieved from documents your team uploaded arrive as reference. On a conflict, the prompt tells the agents that the acceptance criteria govern. So a criterion that states the outcome and leaves the rule unsaid leaves the rule to be inferred from whatever else happens to be in scope.',
    weak: 'The operations report shows accurate review days.',
    strong: 'Review days exclude any day on which requested documents were outstanding.',
  },
  {
    test: 'Is there one example, with numbers, and the answer you expect?',
    why:
      'The example is what a reviewer holds the proposal against. It is also the most useful thing you can give test generation, which receives the criteria line by line. A criterion with no example is agreed by everyone in the room and understood differently by each of them.',
    weak: 'Paused clocks are handled correctly.',
    strong: CLOCK_SENTENCE,
  },
  {
    test: 'Does it say what is excluded?',
    why:
      'The change planner selects a small set of repository files it judges relevant to the item and works from those. What a criterion does not mention is not narrowed later, it is simply absent. A proposal that counts every record is a reasonable reading of a criterion that excluded none.',
    weak: 'Count review days for each claim.',
    strong: 'Withdrawn and duplicate claims are out of scope for this measure.',
  },
  {
    test: 'Is each criterion on its own line?',
    why:
      'Test generation receives the acceptance criteria split on newlines, one criterion per line. A paragraph holding three requirements arrives as one requirement, and comes back as one case covering the easiest of the three. This is the cheapest of the six tests to pass and the one most often failed.',
    weak:
      'Exclude pending days, round part-days up, and leave the existing total column unchanged.',
    strong:
      'Three lines. Exclude pending days. Round part-days up. Leave the existing total column unchanged.',
  },
  {
    test: 'Could a reviewer write a test that fails?',
    why:
      'Acceptance-criteria coverage is one of six dimensions the proposals are ranked on. A criterion nobody can fail cannot be covered or missed either, so it contributes nothing to the ranking and nothing to the review. If you cannot imagine the failing case, the criterion is a preference.',
    weak: 'The report should be intuitive for the operations team.',
    strong: 'The report shows, for each claim, which days were excluded and why.',
  },
  {
    test: 'Does it name who settles what you left open?',
    why:
      'A first run is most useful for the questions it surfaces rather than the ones it resolves. A criterion that names its owner turns one of those questions into a decision somebody can make. One that does not leaves the agents to pick, and leaves your reviewer unsure whether a difference of opinion is a defect.',
    weak: 'Use the standard rounding.',
    strong:
      'Round part-days up. If that is wrong, the claims operations lead decides and this line changes.',
  },
];

const AC_BEFORE_LINES = [
  'Report shows review days.',
  'Should handle paused claims correctly and be intuitive for the operations team.',
];

const AC_AFTER_LINES = [
  'Review days exclude any day on which requested documents were outstanding.',
  `Worked example: ${CLOCK_SENTENCE}`,
  'Withdrawn and duplicate claims are out of scope for this measure.',
  'The report shows, for each claim, which days were excluded and why.',
  'Round part-days up. If that is wrong, the claims operations lead decides and this line changes.',
];

/** The before and after on the same request, built from the claims fixture. */
export const AC_REWRITE = {
  request: 'Add review days to the claims operations report.',
  rule: CLAIMS_RULE,
  before: AC_BEFORE_LINES,
  after: AC_AFTER_LINES,
  note:
    `Same request, same rule, ${AC_AFTER_LINES.length} lines instead of ${AC_BEFORE_LINES.length}. ` +
    'Nothing in the second version is new information: all of it was known to the person who wrote the first, and none of it reached the run.',
};

/** What a run is given, and in what role. */
export const AC_INPUTS: { from: string; what: string }[] = [
  { from: 'The work item', what: 'Title, description and acceptance criteria, as written.' },
  {
    from: 'The items above it',
    what: 'The story and the epic, up to three hops, as background rather than authority.',
  },
  {
    from: 'Your documents',
    what: 'Passages retrieved for this item from documents your team uploaded, as reference.',
  },
  {
    from: 'The repository',
    what: 'A small set of files the change planner selects as relevant, and a listing of file names.',
  },
];

// ---------------------------------------------------------------------------
// Guide 2: scoping a first work item
// ---------------------------------------------------------------------------

export interface ScopeQuestion {
  question: string;
  why: string;
  good: string;
  poor: string;
}

export const SCOPE_QUESTIONS: ScopeQuestion[] = [
  {
    question: 'Does its meaning depend on a rule written somewhere else?',
    why:
      'This is the whole point of a first run. An item whose meaning is obvious from the ticket is useful work and a poor test: it tells you the agents can write code, which was not the question. An item whose correctness turns on a policy, a program definition or an operating procedure tells you whether that meaning reached the implementation.',
    good: 'A measure defined in an operating guide, where two honest readings produce different software.',
    poor: 'Rename a column. Add a field to a form. Fix a typo in a label.',
  },
  {
    question: 'Can one person say whether the result is right?',
    why:
      'A first run should end in a decision rather than a meeting. If three owners each hold part of the answer, settle that between them first, because the run will not settle it for you. Two people is the right number: one who owns the rule and one who owns the implementation.',
    good: 'One business owner for the rule, one engineer for the code.',
    poor: 'A change where finance, operations and compliance each own a piece of the definition.',
  },
  {
    question: 'Does it land in a few files, or across a subsystem?',
    why:
      'The change planner selects a small set of files it judges relevant and works from those, never the whole repository. A tightly scoped item gives it less to be wrong about and gives your reviewer a diff they can read in one sitting. A subsystem-wide change gives you a large diff and no clear reason for any single part of it.',
    good: 'A report query and the function that computes the measure.',
    poor: 'A rename that touches every caller. A framework upgrade. A new module.',
  },
  {
    question: 'Is everything it depends on already on the default branch?',
    why:
      'A run generates against the default branch, so work that has not landed there is invisible to it. Kandryn checks the order first and warns when a prerequisite is still open, and clearing that warning takes a reason, recorded with the person who gave it. For a first run, pick something with nothing in front of it and leave that machinery out of the picture.',
    good: 'An item with no open blockers and no sibling work in flight.',
    poor: 'The second half of a change whose first half is still in review.',
  },
  {
    question: 'Is the business consequence reversible?',
    why:
      'The software side is reversible by construction. A run writes only to its own branch, a person presses Commit, and the result goes through whatever review your team already runs. Nothing merges itself. The question is the other side: if the proposal were accepted and wrong, would anyone outside the team notice before you caught it?',
    good: 'An internal report, a back-office measure, a column nobody keys off yet.',
    poor: 'Anything on a customer-facing payment, eligibility or notification path.',
  },
];

/** What the server does before any code is generated, in order. */
export const SCOPE_BEFORE: { title: string; body: string }[] = [
  {
    title: 'The order check',
    body:
      'Deterministic and model-free. It reads the dependency edges your tracker already holds, plus any a person confirmed, and warns when the item depends on work that has not landed on the default branch. No edge in that graph is a model guess. A clear item starts with no dialog at all.',
  },
  {
    title: 'The plan',
    body:
      'A small set of repository files the planner selects as relevant to the item, chosen from a listing of file names. This is where scope shows up first: if the plan names files you did not expect, the criteria were broader than you meant.',
  },
  {
    title: 'The confidence check',
    body:
      'A plan the server scores as weak parks the run and waits for a person to approve it, edit it or reject it. Nothing is generated until somebody decides. A run with no usable plan is not parked, it simply proceeds.',
  },
];

/** Three ways a first run goes wrong that have nothing to do with the code. */
export const SCOPE_PITFALLS: { title: string; body: string }[] = [
  {
    title: 'Nobody agreed what to compare it against',
    body:
      'Write down, before the run, how the same work goes today and what you will look at afterwards. A run with no agreed comparison produces an interesting afternoon and no decision, and each person in the room remembers it differently a week later.',
  },
  {
    title: 'The rule was never written down',
    body:
      'A run can only read what exists. A rule that lives in one person\'s head reaches the agents only when somebody types it into the acceptance criteria or uploads the document it is written in. If the first run is the first time the rule has ever been written down, that is a real result, and it is a different result from the one you were testing for.',
  },
  {
    title: 'The item was chosen to be hard',
    body:
      'Picking the gnarliest thing in the backlog answers a question you do not have yet. A first run is for finding out whether the context reaches the implementation at all. Save the hard one for the third run, when you know what a normal one looks like.',
  },
];

/** Two candidates from the same program, one chosen and one deferred. */
export const SCOPE_PAIR = {
  rule: HHS_RULE,
  chosen: {
    item: 'Add the wait-time measure to the program report.',
    why:
      `Its correctness turns entirely on which milestone starts the clock. Measured from authorization the wait is ${waitFromAuthorization()} days; measured from the referral it is ${waitFromReferral()} days. Both are defensible from the ticket, only one matches the rule, and the difference is visible in a single number a reviewer can check.`,
  },
  deferred: {
    item: 'Rebuild the program dashboard.',
    why:
      'Several measures, several owners, and a diff nobody can hold against one rule. It may well be the more valuable piece of work. It is a poor way to find out whether the context reached the code.',
  },
};

// ---------------------------------------------------------------------------
// Guide 3: requiring the security check
// ---------------------------------------------------------------------------

export interface GateStep {
  title: string;
  body: string;
  success: string;
  limit: string;
}

export const GATE_STEPS: GateStep[] = [
  {
    title: 'Run the scan once, on a committed change.',
    body:
      'The security scan is something a person starts, on a run whose change has already been committed. It does not run on its own. Until one scan has posted, the check does not exist in your repository and there is nothing for a rule to require.',
    success:
      'A result on the run, and a status named kandryn/security against the commit on GitHub, or against the pull request on Azure Repos.',
    limit:
      'On Azure Repos the status attaches to a pull request, so a run without one has nothing to post to. Posting is also non-fatal: if it fails, the run still succeeds and the check is simply absent.',
  },
  {
    title: 'Require that check on the branch you protect.',
    body:
      'On GitHub, add kandryn/security to the required status checks of a ruleset or a branch protection rule on your default branch. On Azure DevOps, add it as a branch policy. This is the step that changes anything: until you take it, the check reports and blocks nothing.',
    success:
      'The pull request checks list shows the requirement, and merging is unavailable while the check is failing.',
    limit:
      'Kandryn cannot configure this for you. It writes only to its own branch and has no merge path in its code, which is why the enforcement has to live in your repository.',
  },
  {
    title: 'Decide what happens when no scan has run.',
    body:
      'Because a person starts each scan, a required check has no result at all on a pull request nobody scanned, and a required check with no result is not satisfied. That pull request waits. Choose deliberately: either running the scan becomes part of review, or the rule is scoped to the branches where a scan is expected.',
    success:
      'Every pull request your rule covers either has a scan result or has a named person responsible for producing one.',
    limit:
      'This is the configuration mistake that turns a useful gate into a blocked queue a week later. Decide it before you require the check, not after.',
  },
  {
    title: 'Confirm it on one pull request.',
    body:
      'Open one, let a scan post a pass, and check that merging behaves as you expect. Then look at a failing result if you can produce one. A gate nobody has watched fail is a gate whose shape nobody knows.',
    success:
      'A passing check merges, a failing one does not, and the reviewer can see which finding caused it.',
    limit:
      'The gate fails on a critical or high finding, and also when a file could not be read, which fails closed. Medium and lower findings report without blocking.',
  },
  {
    title: 'Decide who can clear a block, on both sides.',
    body:
      'There are two different bypasses and they belong to different people. Your repository rule decides who may merge past a failing check, through a GitHub ruleset bypass actor or an Azure DevOps policy exemption. Inside Kandryn, clearing a blocked gate takes a written reason, and the findings are frozen into the record alongside the person who cleared it.',
    success: 'Both answers are written down, and the people holding them know that they do.',
    limit:
      'Where a project requires a second approver, the person who triggered the run cannot clear its gate. A run from before trigger attribution cannot be cleared at all while that setting is on.',
  },
];

/** What the check is, and the four things it is not. */
export const GATE_SCOPE: { k: string; v: string }[] = [
  {
    k: 'What it is',
    v: 'A status check carrying the result of one scan of one committed change.',
  },
  {
    k: 'What enforces it',
    v: 'Your repository rule. Kandryn reports the result; the rule is what blocks a merge.',
  },
  {
    k: 'What it never does',
    v: 'Merge, approve or deploy. There is no merge call anywhere in Kandryn.',
  },
  {
    k: 'What it cannot see',
    v: 'The scan reads one file at a time with no cross-file context, so issues that only appear across several files, or in a dependency manifest, are largely out of its reach.',
  },
  {
    k: 'How findings are grouped',
    v: 'Against the OWASP Top 10 (2021). It is one check beside the ones your team already runs, not a replacement for them.',
  },
];

// ---------------------------------------------------------------------------
// The index the cards, the menu and the sitemap read
// ---------------------------------------------------------------------------

export const GUIDES: GuideMeta[] = [
  {
    slug: 'acceptance-criteria',
    label: 'Writing acceptance criteria',
    kicker: 'Write',
    h1: 'Write acceptance criteria an agent can implement.',
    lead:
      'The acceptance criteria are the part of a work item that decides whether an implementation is correct. They are also what the proposals are ranked against and what the test cases are written from. Run these tests against a draft before you start a run.',
    metaTitle: 'Writing Acceptance Criteria',
    metaDescription:
      'Tests to run against a draft work item before a run: name the rule, give one worked example, state the exclusions, one criterion per line, make it falsifiable, and name who settles what is left open.',
    card:
      'Tests to run against a draft before you start a run, each with a line that fails and the same line rewritten to pass.',
    countLabel: 'tests',
    count: AC_TESTS.length,
  },
  {
    slug: 'scope-a-work-item',
    label: 'Scoping a first work item',
    kicker: 'Scope',
    h1: 'Scope a first work item.',
    lead:
      'The first item you run decides what you learn from running it. These questions separate an item worth running from one that will tell you more about your tracker than about your software.',
    metaTitle: 'Scoping a First Work Item',
    metaDescription:
      'The questions that separate a work item worth running from one that teaches you nothing: whether its meaning depends on a written rule, who can judge it, how far it reaches, what it waits on, and whether it is reversible.',
    card:
      'Questions that separate an item worth running from one that teaches you nothing, plus what the server checks before any code is written.',
    countLabel: 'questions',
    count: SCOPE_QUESTIONS.length,
  },
  {
    slug: 'require-the-security-check',
    label: 'Requiring the security check',
    kicker: 'Configure',
    h1: 'Require the security check before a merge.',
    lead:
      'The security scan posts a status check. Your repository decides whether that check can stop a merge. Here is how to turn a report into a gate, and the one configuration mistake that leaves a pull request waiting indefinitely.',
    metaTitle: 'Requiring the Security Check',
    metaDescription:
      'Turn the kandryn/security status check into a merge gate: run a scan once, require the check in a ruleset or branch policy, decide what happens when no scan has run, confirm it, and settle who can clear a block.',
    card:
      'Steps to turn the kandryn/security status check into a merge gate, including the mistake that leaves a pull request waiting indefinitely.',
    countLabel: 'steps',
    count: GATE_STEPS.length,
  },
];

export function guideBySlug(slug: string): GuideMeta | undefined {
  return GUIDES.find((g) => g.slug === slug);
}
