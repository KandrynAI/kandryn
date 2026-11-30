// All marketing copy, mock data and static arrays live here. Components import
// from this file and never inline strings. (Rebuild spec: site.ts.)

export const SITE = {
  name: 'Kandryn',
  // Rendered in the footer brand column on every page, under the logo, so it
  // leads with the outcome and names the mechanism second, as the homepage
  // does. The wording stays inside the live hero's claim rather than being a
  // new formulation: a line on every page is the wrong place to invent one
  // the rest of the site does not make.
  //
  // Kept close to the length of the line it replaced, because below 640px the
  // footer is a two-column grid and the brand column is about 150px wide on a
  // phone. Measured in that column: the same 3 lines as the old line at
  // 1440px, and one line more at 390 and 320. The full hero sentence ran to 6
  // and 7 lines there, which is a ribbon rather than a paragraph.
  tagline: 'Deliver business improvements sooner, with the business context behind each change.',
  domain: 'kandryn.com',
  email: 'hello@kandryn.com',
  // The API lives with the app project (app.kandryn.com); the marketing site is
  // a separate origin, so its form posts are absolute cross-origin calls (A1).
  apiBaseUrl: 'https://app.kandryn.com',
  // The app SPA is a separate Vercel project on its own domain. It builds with
  // BASE_PATH=/, so its sign-in route is /sign-in (App.tsx <Route path="/sign-in">).
  appUrl: 'https://app.kandryn.com',
};

// Four items. The logo is the route home, and FAQ, Contact, Trust, Privacy
// and Terms live in the footer. Keeping them in the top nav gave five
// supporting pages the same visual weight as the product itself.
export const NAV_ITEMS = [
  { label: 'Product', href: '/how-it-works' },
  { label: 'Integrations', href: '/integrations' },
  { label: 'Resources', href: '/resources' },
  // 'Security' pointed at a page titled Trust & Security, so the label did not
  // match the page. The full title does not fit the four-item row at 390px: it
  // lands 18px past the right edge and sits clipped until the row is scrolled.
  // 'Trust' matches the route and the first word of the page title, and fits.
  // The footer legal bar still carries the full name.
  { label: 'Trust', href: '/trust/' },
];

export const HOW_SECTIONS = [
  {
    n: '01', phase: 'run', title: 'Context',
    body: 'Before an agent sees anything, the run assembles the case file. It starts with the work item and its acceptance criteria, then adds the parent story and epic above it, the repository files the change planner selects as relevant, and any passages from documents you uploaded that bear on the same work. The repository index and the detected stack profile are already in place, so the agents write in the language, framework and test conventions already in your repository rather than generic pseudocode. Background stays background: where a parent item or a document disagrees with the acceptance criteria, the acceptance criteria govern. A plan that scores as weak parks the run for a person to approve, edit or reject before anything is generated.',
    detailLabel: 'WHAT GOES IN',
    details: ['Work item title, description and acceptance criteria', 'The parent story and epic above it, up to three levels', 'Relevant repository files, chosen by the change planner', 'The directory tree, so the plan targets paths that exist', 'The detected stack profile, and the project styling when the change touches the interface', 'Passages from documents you uploaded, retrieved for this item', 'Your refinement prompt, if you wrote one'],
  },
  {
    n: '02', phase: 'run', title: 'Two answers',
    body: 'Raptia and Fovea run in parallel against the same case file. They reason differently by design, so when one misreads the acceptance criteria, the other usually does not.',
    detailLabel: 'WHY PARALLEL',
    details: ['One shared context, two independent reasoning paths', 'No sequential prompting, so no shared blind spot', 'Either answer is committable: Synthesia tells you which, and scores it out of 10', 'Both are kept on the run for later comparison'],
  },
  {
    n: '03', phase: 'run', title: 'Synthesia ranks',
    body: 'Synthesia scores each suggestion on five model-judged dimensions plus a mechanical coherence check, weights them into a single score out of 10, and flags the leader as Recommended with a plain-English explanation of its reasoning. Two behavior signals, ambiguity handling and surgical precision, are scored alongside it and shown on the run, but carry no weight in the ranking.',
    detailLabel: 'SCORED ON',
    details: ['Correctness: does it solve the stated problem? (30%)', 'Coherence (15%) - a mechanical cross-file check. It runs on multi-file C# changes today and scores neutral everywhere else, so on other stacks the weight neither helps nor penalises a suggestion.', 'Convention adherence, does it match existing patterns? (15%)', 'AC coverage, how many criteria does it address? (15%)', 'Readability, is it clear and maintainable? (15%)', 'Minimal diff, does it change only what is needed? (10%)'],
  },
  {
    n: '04', phase: 'run', title: 'Commit',
    body: 'Committing creates the deterministic branch task/<id>, writes the change, and opens a pull request titled with the work item. The item moves to review and the run records which suggestion won.',
    detailLabel: 'WHAT LANDS',
    details: ['Branch task/<id>, from the default-branch head', 'One commit containing the chosen suggestion', 'PR titled [Kandryn] <work item title>', 'Work item moved to review, run marked succeeded'],
  },
  {
    n: '05', phase: 'scheduled', title: 'Schedule and sweep',
    body: 'A run can be queued up to thirty days out. Every five minutes the dispatcher claims what is due, runs it, and emails you the outcome, including the failures, with the reason attached.',
    detailLabel: 'THE LOOP',
    details: ['Up to twenty pending runs per user', 'Claimed two at a time, no double-dispatch', 'Runs stuck over twenty minutes are failed', 'Completion and failure both send email'],
  },
  {
    n: '06', phase: 'ondemand', title: 'Veria reviews',
    body: 'After you commit a suggestion, Veria reads the committed code against the acceptance criteria and writes a structured review: what was addressed, what was missed, and what the human reviewer should focus on.',
    detailLabel: 'WHAT VERIA CHECKS',
    details: ['Which acceptance criteria are fully covered', 'Which are partially addressed or missing', 'Specific strengths in the committed code', 'Risks or gaps to watch in code review'],
  },
  {
    n: '07', phase: 'ondemand', title: 'Aegis secures',
    body: 'Run Aegis on a committed run and it scans each changed file on its own for injection flaws, hardcoded secrets, authentication bypasses and other OWASP Top 10 (2021) categories. High and Critical findings fail the status check it posts to the pull request; that check blocks a merge once your branch rules require it. Medium and Low findings create sub-tasks in your tracker. Remediate Now creates the ticket, syncs it to the board, and starts a new run with the remediation brief pre-filled, closing the security loop without leaving Kandryn.',
    detailLabel: 'WHAT AEGIS CHECKS',
    details: ['Injection: SQL, NoSQL, command, LDAP, XPath', 'Hardcoded secrets, API keys, and credentials', 'Authentication and authorisation flaws', 'Cryptographic weaknesses and insecure data exposure', 'SSRF, XXE and deserialization issues', 'Missing input validation and rate limiting', 'Categorised against OWASP Top 10 (2021)', 'Each changed file is scanned independently; a file that cannot be scanned fails the gate rather than passing it'],
  },
  {
    n: '08', phase: 'ondemand', title: 'Narratia documents',
    body: 'Narratia generates an operational runbook from the completed run: what changed and why, deployment steps specific to this change, rollback procedure, validation commands, and a summary of Veria and Aegis findings. Pushed to Confluence via REST API, Notion via the Notion API, or committed as docs/runbooks/ITEM-KEY.md to the same PR branch, which needs no extra credentials.',
    detailLabel: 'RUNBOOK SECTIONS',
    details: ['Summary, the change in two or three sentences', 'What changed, the files and the reasoning', 'Deployment steps, specific to this change', 'Rollback procedure, referencing the branch and PR', 'Validation, how to verify it is working in production', 'Test cases, from the generated test suite', 'Security notes, Aegis gate status and findings', 'References, work item key, branch, commit hash, PR link'],
  },
];

/**
 * The phases a reader has to be able to tell apart.
 *
 * Stages 01-04 run every time. 06-08 only run when someone presses the button
 * on a committed run. Presenting all eight as one undifferentiated list is how
 * "Aegis scans every committed change" became plausible enough to publish.
 */
/**
 * The page's opening, in the sponsor's terms rather than the pipeline's.
 *
 * Eight stages is the right level of detail for an engineer evaluating the
 * product and the wrong one for the person who approved the evaluation. These
 * four moves are what the eight stages add up to, and they run above them.
 */
export const HOW_LEAD = [
  { n: '01', title: 'A business request', body: 'One item from your board, with its acceptance criteria. Nothing starts without one.' },
  { n: '02', title: 'Context assembled', body: 'The parent story and initiative above it, the repository files that bear on it, and passages from documents you uploaded. Where background and the acceptance criteria disagree, the acceptance criteria win.' },
  { n: '03', title: 'A proposal', body: 'Two attempts at the change, ranked against each other, with the reasoning shown. Committing one opens a pull request on its own branch.' },
  { n: '04', title: 'A review decision', body: 'Your reviewers and your CI decide what merges. Review, security scanning and runbooks are three more buttons, run when you ask.' },
];

export const STAGE_PHASES = [
  { key: 'run', label: 'Every run', note: 'Happens each time you press Run, in this order.' },
  { key: 'scheduled', label: 'If you schedule it', note: 'The same pipeline, claimed by the dispatcher instead of by you.' },
  {
    key: 'ondemand',
    label: 'After the commit, when you ask',
    note: 'None of these start on their own. Each is a button on the run, and each needs the model key you saved in Settings.',
  },
];

/** What Kandryn will not do. Each one is checkable in the product. */
export const LIMITS = [
  { title: 'It does not merge', body: 'Kandryn opens the pull request and stops. Merging is your review, your rules and your CI.' },
  { title: 'It does not touch your default branch', body: 'Work lands on task/<id>, and nothing else is ever written. Re-committing a work item moves that branch to the new commit, so keep your own work elsewhere.' },
  { title: 'It does not read your whole repository', body: 'A handful of files selected as relevant to the work item. The planner also sees the directory listing, names only and capped.' },
  { title: 'It does not run the post-commit agents by itself', body: 'Review, security and runbook generation are three buttons. A run that nobody follows up on has none of them.' },
  { title: 'It does not write to your tracker uninvited', body: 'New items and test cases go up only when you push them. The single automatic write-back is a status change when an item closes.' },
  { title: 'It does not hold a model contract on your behalf', body: 'Every call uses the API keys you or your workspace admin saved, so the usage, the terms and the retention settings are all on your own account.' },
];

/**
 * What you actually connect.
 *
 * This list used to carry the six agents as peer cards beside Jira and GitHub.
 * An agent is not an integration, it is the product, and mixing them left
 * the page unable to answer the one question it exists for: what do I have to
 * plug in? Confluence and Notion were missing entirely despite having their
 * own credentials. The agents are described on /how-it-works.
 */
export const CONNECTORS = [
  {
    kind: 'Work Tracking',
    name: 'Jira',
    body: 'Syncs the epic→story→task hierarchy into a board, resolves parents in two passes, and writes new items and test cases back when you ask it to.',
    creds: 'JIRA_DOMAIN · JIRA_EMAIL · JIRA_API_TOKEN',
    note: 'Uses the enhanced JQL search endpoint; your domain is normalized for you.',
  },
  {
    kind: 'Work Tracking',
    name: 'Azure Boards',
    body: 'The work-tracking half of Azure DevOps. The same sync against Azure Boards, with Feature mapped onto epic so the hierarchy lines up with Jira projects. Backlog rank is read here, so run-order checks can use it.',
    creds: 'AZURE_DEVOPS_ORG · AZURE_DEVOPS_PROJECT · AZURE_DEVOPS_PAT',
    note: 'Work-item creation and test-case push are both supported. Azure Boards is a tracker and is listed separately from Azure Repos below: connecting one does not connect the other, and each takes its own credential.',
  },
  {
    kind: 'Source Control',
    name: 'GitHub',
    body: 'Branch, commit and pull request. Stack detection reads the repository on connect, and the test-script commit stacks onto the existing PR rather than overwriting it.',
    creds: 'GITHUB_TOKEN (PAT) or the OAuth token from sign-in',
    note: 'The primary provider, and the one we test first on every release.',
  },
  {
    kind: 'Source Control',
    name: 'Azure Repos',
    body: 'The source-control half of Azure DevOps, and a separate connection from Azure Boards. Commits and pull requests against an existing file tree, for teams whose code lives beside their boards.',
    creds: 'AZURE_REPOS_ORG · AZURE_REPOS_TOKEN',
    note: 'Edits to existing files are reliable; brand-new file adds can fail. To use the security gate here, the token also needs permission to post pull request statuses. Code alone is not enough.',
  },
  {
    kind: 'Documentation',
    name: 'Confluence',
    body: 'A destination for generated runbooks. Without it, a runbook is still written and can be committed to the pull request branch as Markdown.',
    creds: 'CONFLUENCE_DOMAIN · CONFLUENCE_EMAIL · CONFLUENCE_API_TOKEN · CONFLUENCE_SPACE_KEY',
    note: 'Nothing is published to Confluence unless you choose it as the target.',
  },
  {
    kind: 'Documentation',
    name: 'Notion',
    body: 'The same, against a Notion parent page. Also optional, and also never written to unless you pick it.',
    creds: 'NOTION_API_TOKEN · NOTION_PARENT_PAGE',
    note: 'Markdown to the pull request branch needs no credentials at all.',
  },
];

/**
 * The keys the agents run on. Stated once, in one place, because getting this
 * wrong is the error most likely to waste a prospect's first hour.
 */
export const MODEL_KEYS = {
  heading: 'Model access',
  body:
    'Kandryn does not resell model capacity. Every call is made with a key you saved, so usage appears on your own account and the provider terms that apply are the ones you already agreed to. A workspace admin can hold the keys for the whole workspace, so a new member does not need their own. Where the workspace allows it, a personal key overrides the workspace one for that person.',
  keys: [
    { name: 'Primary model key', need: 'Required', body: 'Change planning, generation, ranking, review, security scanning and runbooks. Without it, every agent except the second generation agent refuses to run.' },
    { name: 'Second model key', need: 'Required for the second proposal', body: 'The second generation agent. Without it a run still completes, but with one proposal instead of two to compare.' },
  ],
};

export const CAPABILITY_MATRIX = [
  { cap: 'Read hierarchy', jira: 'Yes', ado: 'Yes', gh: 'Not applicable', ar: 'Not applicable' },
  { cap: 'Create work items', jira: 'Yes', ado: 'Yes', gh: 'Not applicable', ar: 'Not applicable' },
  { cap: 'Push test cases', jira: 'Yes', ado: 'Yes', gh: 'Not applicable', ar: 'Not applicable' },
  { cap: 'Status write-back', jira: 'On close', ado: 'On close', gh: 'Not applicable', ar: 'Not applicable' },
  { cap: 'Branch and commit', jira: 'Not applicable', ado: 'Not applicable', gh: 'Yes', ar: 'Existing files' },
  { cap: 'Open pull request', jira: 'Not applicable', ado: 'Not applicable', gh: 'Yes', ar: 'Yes' },
  { cap: 'Stack detection', jira: 'Not applicable', ado: 'Not applicable', gh: 'Yes', ar: 'Yes' },
  { cap: 'Security gate (stop gate)', jira: 'Not applicable', ado: 'Not applicable', gh: 'Yes', ar: 'Yes' },
  { cap: 'Runbook push', jira: 'Not applicable', ado: 'Not applicable', gh: 'Markdown to PR', ar: 'Markdown to PR' },
];

export const CAPABILITY_FOOTNOTE =
  'Azure Boards is the tracker and Azure Repos is the repository. They are two ' +
  'connections with two credentials, and a team can use either without the other. ' +
  'Security gate: Aegis posts the kandryn/security check on both providers, ' +
  'and it blocks a merge only once you require it in a GitHub ruleset or ' +
  'branch protection rule, or an Azure DevOps branch policy. On Azure Repos ' +
  'the check attaches to the pull request, so a run with no pull request has ' +
  'nothing to post to. GitHub is the primary, auto-synced provider: on Azure ' +
  'Repos a commit edits existing files, and adding a brand-new file can fail. ' +
  'Runbook push to Confluence and Notion requires separate credentials in Settings.';

export const QUICKSTART = [
  {
    n: '01',
    title: 'Connect your credentials',
    body: 'Save the two model API keys the agents run on, plus your tracker and repository credentials. A workspace admin can hold them for everyone instead.',
    success: 'Each credential shows as connected after it is saved. They are tested as you save them, so a bad token fails there rather than on your first run.',
    limit: 'Two model keys, not one: with a single key a run still completes, but with one proposal instead of two to compare.',
    time: '5 min',
  },
  {
    n: '02',
    title: 'Bind your first project',
    body: 'One tracker project to one repository. Both bindings are validated live before the project is created.',
    success: 'The project opens with the repository shown on it, and a second attempt at the same tracker project is refused with a link to the one that already holds it.',
    limit: 'One repository per project. Optional: add architecture or requirements documents right after, which is where background passages come from.',
    time: '2 min',
  },
  {
    n: '03',
    title: 'Sync and read the board',
    body: 'Pull the epic, story and task hierarchy in from the tracker and check that the parents resolved the way you expect.',
    success: 'Items appear in columns with their tracker keys and their parents attached.',
    limit: 'The board is only as current as the last sync. Nothing watches the tracker for you.',
    time: '1 min',
  },
  {
    n: '04',
    title: 'Run one small item',
    body: 'Pick something mechanical for the first run, not the payments rewrite. Watch the timeline while it works.',
    success: 'The run reaches succeeded with one or two proposals, a score and an explanation, and a context line saying what it read.',
    limit: 'A plan that scores as weak parks the run and waits for you to approve, edit or reject it before anything is generated.',
    time: '4 min',
  },
  {
    n: '05',
    title: 'Review the pull request',
    body: 'Normal review, normal CI, in the repository you already govern.',
    success: 'A branch and a pull request, with the change on it and nothing on your default branch.',
    limit: 'Nothing merges itself. Kandryn has no merge path in its code.',
    time: 'Your call',
  },
  {
    n: '06',
    title: 'Run the checks you want',
    body: 'Review, security scanning and runbook generation are three separate buttons on a committed run.',
    success: 'Each produces its result on the run, and the security scan posts a status check against the commit or the pull request.',
    limit: 'None of the three runs on its own, and the status check blocks a merge only once you require it in your branch rules.',
    time: '2 min',
  },
];

export const CHANGELOG = [
  { date: '2026-11-18', title: 'A run that cannot read your repository now fails', body: 'It used to log the problem and generate anyway, which produced confident proposals against code it had never seen. A run that cannot reach the repository stops and says so, and a write with no credential is refused before the provider is called.' },
  { date: '2026-11-18', title: 'Generated test suites are no longer cut off', body: 'Test generation and post-commit review were running on half the output budget of generation. A reply that does get cut off now says it was truncated instead of surfacing as a parse error.' },
  { date: '2026-11-17', title: 'An in-app guide for the people who run changes', body: 'A help page inside the product covering what to do at each step, reachable from the rail and from the board.' },
  { date: '2026-11-07', title: 'Runs no longer die moments after starting', body: 'Approving or revising a parked plan used to hand generation to a background task that the hosting platform froze as soon as the request answered. The run then sat until a sweep failed it twenty minutes later. Generation is now started by a request that waits for it.' },
  { date: '2026-10-22', title: 'Sign out from the command rail', body: 'The avatar on the left rail opens an account menu with the signed-in address, a link to Settings and Sign out.' },
  { date: '2026-11-18', title: 'Review a whole repository, not only a generated change', body: 'Point Kandryn at a repository, or at one folder inside it, and it reviews every file and reports the defects a reviewer would raise. Each scan is priced before it starts and records what it actually cost.' },
  { date: '2026-11-18', title: 'Choose what happens when you connect a repository', body: 'Connecting a repository now asks what to do with it: index it, add a security scan, or add a code review as well. Paid options show their estimated cost before you confirm, and the work is picked up in the background.' },
  { date: '2026-11-17', title: 'Workspace-owned credentials', body: 'An admin can hold the tracker, repository and agent credentials for the whole workspace, so a new member does not need their own. Settings is split by who owns the decision, and a personal credential becomes an override the workspace permits.' },
  { date: '2026-11-06', title: 'A live timeline for every run', body: 'A run now shows what each agent did, step by step, while it is still running, and replays the same record afterwards. It carries names, paths, counts and durations, never the text of a work item, a document or a diff.' },
  { date: '2026-10-20', title: 'Generated UI follows the project styling', body: 'Kandryn reads the design tokens, component library and conventions already in your repository, by static parsing only, and gives them to the generation agents when a change touches the interface.' },
  { date: '2026-10-19', title: 'Run order checks, with recorded overrides', body: 'Kandryn generates against your default branch, so a prerequisite that has not landed there is invisible to a run. It now checks run order before starting, shows what the item waits on, and records the reason and the person whenever someone overrides the warning.' },
  { date: '2026-10-19', title: 'Runs read the project, not just the ticket', body: 'A run now carries the parent story and epic above the work item, plus passages from architecture and requirements documents you upload per project. Each run records which context it used, as identifiers and counts.' },
  { date: '2026-08-07', title: 'Aegis remediation loop: Remediate Now', body: 'Security findings can now be pushed to your tracker or fixed immediately with Remediate Now: one click creates the ticket, syncs the board, and starts a new run.' },
  { date: '2026-08-05', title: 'Narratia runbook generation', body: 'After every committed run, Narratia generates an operational runbook and pushes it to Confluence, Notion, or the PR branch as Markdown.' },
  { date: '2026-08-03', title: 'Aegis security agent with stop gate', body: 'Aegis scans committed code for OWASP Top 10 (2021) vulnerabilities. High findings fail the kandryn/security status check, which blocks the merge wherever your branch rules require that check.' },
  { date: '2026-08-01', title: 'Stack-aware generation for all major frameworks', body: 'Raptia and Fovea now detect your stack, React, Node, .NET, Java Spring Boot, Python, Go, and write idiomatic code for each without being told.' },
  { date: '2026-07-24', title: 'Test scripts stack on the open PR', body: 'The generated script now commits onto the branch head instead of the default branch.' },
  { date: '2026-07-11', title: 'Scheduled runs email on failure', body: 'Failures carry the reason and a link straight to the run.' },
  { date: '2026-06-29', title: 'Epic breakdown is editable before it saves', body: 'Proposals arrive as rows you can rewrite, retype or delete.' },
  { date: '2026-06-15', title: 'Duplicate project bindings return a friendly 409', body: 'With a link to the project that already holds the binding.' },
];

export const SECURITY_PRINCIPLES = [
  { title: 'Credentials are per user, and encrypted before storage', body: 'Every key is stored against your user record in an isolated config table. There is no shared pool, no fallback to an environment variable in production, and no key is ever written to a log line. Each value is encrypted with AES-256-GCM, a fresh random IV and an authentication tag per value, before it is written, under a key held as an environment variable rather than in the database. A copy of the database on its own does not yield a usable credential: the key is not in it.' },
  { title: 'Every query is scoped', body: 'Projects, work items, runs and suggestions are all filtered by user on every read and write. There is no global collection a bug could expose.' },
  { title: 'Write access is narrow', body: 'Kandryn creates branches, commits and pull requests, all on task/<id>. It never merges and never writes to your default branch. The one thing it does overwrite is its own branch: re-committing a work item moves task/<id> to the new commit.' },
  { title: 'The tracker stays yours', body: 'Items and test cases are pushed only when you ask. The single automatic write-back is a status change when an item closes.' },
  { title: 'Agents see a case file, not a repository', body: 'Only the files the change planner selects as relevant to the work item, plus the detected stack profile, are passed to the agent pipeline. The planner additionally sees the directory listing, file names only, capped, so it can target paths that exist.' },
  { title: 'Failures are contained', body: 'A run that fails records the error and stops. Nothing half-written reaches your repository, and stuck runs are swept after twenty minutes. A blocked Aegis gate records every finding and stops without writing anything to main.' },
  { title: 'The stop gate is yours to enforce', body: 'Run Aegis on a committed run and it posts a kandryn/security check, a commit status on GitHub and a pull request status on Azure Repos. Require that check in a branch rule and the platform blocks the merge until a High or Critical finding is resolved. Until you do, the check reports but does not block. Kandryn never merges anything itself.' },
];

export const FAQS = [
  { q: 'Does Kandryn merge code?', a: 'No. It creates a branch named task/<id>, commits the suggestion you chose, and opens a pull request. Merging stays with your review rules and your CI.' },
  { q: 'How are credentials handled?', a: 'Tracker credentials (Jira, Azure DevOps) and repository credentials (GitHub, Azure Repos) are stored against your user, tested when you save them, and never written to a log line. Each one is encrypted with AES-256-GCM before it is written, under a key held in the environment rather than in the database, so a copy of the database on its own does not yield a usable credential. Model credentials are yours too: the agents run on the keys you or your workspace admin saved, so the usage appears on your own provider account and no key is shared between users. The Trust page names each provider and what it receives.' },
  { q: 'How much of my repository do the agents see?', a: 'A handful of files, the ones the change planner selects as relevant to the work item, plus the detected stack profile. The planner is also shown the directory listing, so it can target paths that exist, but that is file names only and is capped. No other file contents leave the repository, and nothing outside the repository you bound to the project is read at all.' },
  { q: 'How does Kandryn know about our business?', a: 'It reads the work item, the parent story and epic above it, and the documents you choose to upload. Retrieval happens per run: Kandryn pulls the passages that mention the same things as the item, and the rest of a document is not sent. Documents are background material, not rules. Where a document and the acceptance criteria disagree, the acceptance criteria govern. Kandryn does not infer rules nobody wrote down, and the ranking agent scores whether a suggestion flagged an ambiguity in the criteria or quietly picked one reading, which is shown on the run.' },
  { q: 'Can reviewers see what context a run used?', a: 'Yes. Every run records what went into its prompts: how many parent items, how many document passages, and whether the project styling was used, with the tracker keys and passage ids behind each. Identifiers and counts only, never the text itself. The run page shows it as one line, so a reviewer can tell what informed the change without opening anything else.' },
  { q: 'What happens if a scheduled run fails?', a: 'The run row records the error, the item is left untouched, and the owner gets an email. Runs stuck longer than twenty minutes are swept to failed by the dispatcher.' },
  { q: 'Can it write to my tracker?', a: 'Only where you ask it to: new items and test cases you explicitly push, and a status change when an item closes. Nothing else propagates upstream.' },
  { q: 'Which providers work best?', a: 'GitHub is the primary, auto-synced provider. Azure Repos handles branches, commits to existing files, pull requests, stack detection and the security gate; adding a brand-new file can fail there, and the gate needs a pull request to attach to, where GitHub can post against the commit alone.' },
  { q: 'Six agents. Why so many?', a: 'Each agent has a distinct role. Raptia and Fovea generate competing suggestions in parallel. They reason differently by design, so when one misreads the ticket, the other usually does not. Synthesia scores both and recommends the stronger answer out of 10. Veria reviews the committed code against the acceptance criteria after commit. Aegis scans for security vulnerabilities and fails its status check on a High finding, which blocks the merge once your branch rules require that check. Narratia writes the operational runbook. Together they cover the full delivery loop from generation to documentation.' },
  { q: 'What does Aegis scan for?', a: 'Aegis checks for OWASP Top 10 (2021) vulnerabilities: injection flaws (SQL, NoSQL, command), authentication and authorisation flaws, cryptographic weaknesses, hardcoded secrets, insecure data exposure, missing input validation, and SSRF, XXE and deserialization issues. It reads one changed file at a time with no cross-file or dependency-manifest context, so categories that depend on how files relate, broken access control, vulnerable components, are largely out of its reach. Each finding has a severity (Critical, High, Medium, Low, Info), an OWASP category, a line reference, and a remediation step. High and Critical findings fail the status check Aegis posts to the pull request, which blocks a merge once your branch rules require it. Medium and Low findings create tracker tickets.' },
  { q: 'Can Kandryn fix its own security findings?', a: 'Yes, that is what Remediate Now is for. Click it on any Aegis finding and Kandryn creates the tracker ticket, syncs it to the board, and immediately starts a new run with the security finding and its remediation as the brief for Raptia and Fovea. The loop closes in the same session without switching tools.' },
  { q: 'What does Narratia put in the runbook?', a: 'Eight sections: a summary, what changed and why, deployment steps specific to this change, a rollback procedure referencing the branch and PR, validation commands to confirm it is working in production, the generated test cases, security findings from Aegis, and a references section with the work item key, branch, commit hash, and PR link. Pushed to Confluence, Notion, or committed as Markdown to the same PR branch.' },
  { q: 'What does Kandryn mean by business and domain context?', a: 'The material that says what a request actually means, rather than how it is coded. For a run that is the work item and its acceptance criteria, the parent story and epic above it, passages retrieved from documents your team uploaded to the project, the repository files the change planner selects as relevant, and the stack and styling already detected in that repository. Kandryn assembles those per run and records which of them it used. It does not infer rules nobody wrote down, and it does not go looking outside the project you connected.' },
  { q: 'Where does Kandryn get our rules?', a: 'From the material your team already has, and from nowhere else. The tracker supplies the work item, its acceptance criteria and the story and epic above it. You upload the documents that define your rules to the project, and a run retrieves the passages that mention the same things as the item. The repository supplies the code, the conventions and the tests. Kandryn ships no library of industry rules, does not infer a rule nobody wrote down, and reads nothing outside the project you connected. The examples on the industry pages are fictional illustrations of the kind of rule a customer supplies, not rules the product knows.', link: { label: 'How business and domain context is built', href: '/platform/business-domain-context' } },
  { q: 'Who maintains our source policies and requirements?', a: 'You do. Kandryn reads the requirements, procedures and project documents your team supplies, and your business owners stay the authority on what those sources mean. Nothing Kandryn does edits a policy, and uploading a document does not turn it into a rule the product enforces. If a source goes out of date, the fix is to update the source.' },
  { q: 'What happens when acceptance criteria and background documents disagree?', a: 'The acceptance criteria govern the run. Parent items and uploaded passages travel as background and are marked as background in the prompt, so a document cannot quietly override the thing the work item asked for. If the disagreement matters, that is a signal the request needs clarifying before it is built, and the ranking agent scores whether a proposal flagged the ambiguity or silently picked a reading.' },
  { q: 'Which industries can we explore?', a: 'Any. Kandryn works on any tracker project bound to a repository, and nothing in the product is specific to a sector: it reads the rules your own team has written down, whatever they govern. Six industries have a worked example on this site, which is where to go to see the idea applied to work you recognize: Health and Human Services, Public Safety, Retail, Banking and Financial Services, Property and Casualty Insurance, and Health Insurance. Those six are the examples written so far, not a list of what is supported.' },
  { q: 'What makes a good first pilot?', a: 'One scoped work item whose meaning depends on a rule written somewhere else, with the document that holds that rule, one example of the expected result, and a named business reviewer and engineer. Small enough to review in one sitting, real enough that getting it wrong would be noticed. The Pilot Guide sets out what to prepare and what to record.' },
  { q: 'Who approves the software change?', a: 'Your team. Kandryn opens a pull request on its own branch and stops there, so the approval and the merge happen in the repository you already govern, under the rules you already have. Auto-commit is a per-run setting that decides whether the top-ranked proposal is committed to that branch without a second click. It does not merge anything, and it does not change who approves.' },
  { q: 'What does our security team need to configure?', a: 'Four things, and all of them are yours rather than ours. The branch rule that decides whether the security status check blocks a merge, because until you require it the check reports and blocks nothing. Who holds the workspace credentials, and whether a person may use their own instead. How long the audit log is retained. And which repository you are willing to connect for a pilot, since a run only ever reads the one bound to its project.', link: { label: 'Trust & Security', href: '/trust/' } },
  { q: 'How can our security team evaluate Kandryn?', a: 'Start with the Trust and Security page, which lists how credentials are stored, what each agent receives, what is recorded in the audit log, and which third parties process data. Then run a pilot on a repository you are willing to connect and inspect it from the inside: every run records the context it used as identifiers and counts, the audit log records who did what, and the security scan posts a status check your branch rules can require. Security questions go to the contact address on that page.', link: { label: 'Trust & Security', href: '/trust/' } },
  { q: 'How do we discuss commercial terms?', a: 'Ask on the contact form and we will set up a call. Licensing is per developer. We do not publish rates or plan entitlements here, because the conversation usually depends on how many teams start at once and on what your pilot found. A pilot is the better place to begin either way.', link: { label: 'Contact us', href: '/contact?intent=walkthrough' } },
  { q: 'Can I try it on one project?', a: 'That is how every pilot starts: one tracker project, one repository, one real work item run end to end on a shared call.' },
];

/**
 * Three columns, no link twice.
 *
 * Trust & Security appeared in two columns and again in the legal bar below;
 * Contact appeared three times counting "Request access" and "Book a
 * walkthrough", which went to the same page; and Quickstart and Changelog both
 * pointed at /resources with no anchor, so neither moved the reader to the
 * thing it named. The legal bar still carries Privacy, Terms, Trust & Security
 * and Contact, so those are not repeated here.
 */
export const FOOTER_COLS = [
  {
    title: 'PLATFORM',
    links: [
      { label: 'Business & Domain Context', href: '/platform/business-domain-context' },
      { label: 'How Kandryn Works', href: '/how-it-works' },
      { label: 'Review & Governance', href: '/platform/review-governance' },
      { label: 'Integrations', href: '/integrations' },
    ],
  },
  {
    title: 'INDUSTRIES',
    links: [
      { label: 'Health & Human Services (HHS)', href: '/industries/government/health-human-services' },
      { label: 'Public Safety', href: '/industries/government/public-safety' },
      { label: 'Retail', href: '/industries/retail' },
      { label: 'Banking & Financial Services', href: '/industries/banking-financial-services' },
      { label: 'Property & Casualty (P&C) Insurance', href: '/industries/property-casualty-insurance' },
      { label: 'Health Insurance', href: '/industries/health-insurance' },
      { label: 'All industries', href: '/industries' },
    ],
  },
  {
    title: 'USE CASES',
    links: [
      { label: 'Implement a Business Rule', href: '/use-cases/implement-a-business-rule' },
      { label: 'Change an Operational Report', href: '/use-cases/change-an-operational-report' },
      { label: 'Update a Workflow or Approval Queue', href: '/use-cases/update-a-workflow' },
      { label: 'Review a Change Against Requirements', href: '/use-cases/review-against-requirements' },
      { label: 'All use cases', href: '/use-cases' },
    ],
  },
  {
    title: 'RESOURCES',
    links: [
      { label: 'Kandryn University', href: '/university' },
      { label: 'Quickstart', href: '/resources/quickstart' },
      { label: 'Pilot Guide', href: '/resources/pilot-guide' },
      { label: 'Changelog', href: '/resources/changelog' },
      { label: 'FAQ', href: '/faq' },
    ],
  },
  {
    // Trust, Privacy, Terms and Contact also sit in the legal row below. They
    // are the four a reader looks for in both places, and the brief asks for
    // Company to carry them, so the row is the duplicate that goes.
    title: 'COMPANY',
    links: [
      { label: 'About Kandryn', href: '/company' },
      { label: 'Trust & Security', href: '/trust/' },
      { label: 'Contact', href: '/contact' },
      { label: 'Privacy', href: '/privacy/' },
      { label: 'Terms', href: '/terms/' },
    ],
  },
];
// Demo mock data, used only in DemoSection (client component, no API calls)
export const DEMO_BOARD_ITEMS = [
  { key: 'PAY-201', type: 'EPIC', title: 'Refunds hardening', plmStatus: 'In Progress', col: 'progress', canRun: false },
  { key: 'PAY-214', type: 'STORY', title: 'Idempotency keys on the refund endpoint', plmStatus: 'To Do', col: 'open', canRun: true },
  { key: 'PAY-218', type: 'TASK', title: 'Backfill ledger entries for partial refunds', plmStatus: 'To Do', col: 'open', canRun: true },
  { key: 'PAY-221', type: 'BUG', title: 'Webhook retries duplicate the refund event', plmStatus: 'To Do', col: 'open', canRun: true },
  { key: 'PAY-209', type: 'TASK', title: 'Split the settlement worker by provider', plmStatus: 'In Progress', col: 'progress', canRun: true },
  { key: 'PAY-196', type: 'STORY', title: 'Card-network response codes on the receipt', plmStatus: 'In Review', col: 'review', canRun: false },
  { key: 'PAY-188', type: 'TASK', title: 'Rotate the Stripe webhook secret', plmStatus: 'Done', col: 'done', canRun: false },
  { key: 'PAY-174', type: 'STORY', title: 'Refund reason codes in the admin view', plmStatus: 'Done', col: 'done', canRun: false },
  { key: 'PAY-160', type: 'TASK', title: 'Drop the legacy /v1/refund alias', plmStatus: 'Done', col: 'done', canRun: false },
];

export const DEMO_CODE_RAPTIA = `export async function createRefund(req, res) {
  const key = req.header('Idempotency-Key');
  if (!key) return res.status(400).json({ error: 'idempotency_key_required' });

  const existing = await db.query.refunds.findFirst({
    where: and(eq(refunds.userId, req.userId), eq(refunds.idempotencyKey, key)),
  });
  if (existing) return res.status(200).json(existing);

  return await db.transaction(async (tx) => {
    const [row] = await tx.insert(refunds).values({ ...req.body, idempotencyKey: key }).returning();
    await tx.insert(ledger).values(entriesFor(row));
    return res.status(201).json(row);
  });
}`;

export const DEMO_CODE_FOVEA = `const seen = new Map();

export function refundOnce(key, fn) {
  if (seen.has(key)) return seen.get(key);
  const p = fn();
  seen.set(key, p);
  return p;
}`;

export const DEMO_TESTS = [
  { given: 'a refund request carrying an unseen Idempotency-Key,', when: 'the endpoint is called once,', then: 'a refund row and its ledger entries are written.' },
  { given: 'the same key replayed within the retry window,', when: 'the endpoint is called again,', then: 'the stored refund is returned and no second ledger entry appears.' },
  { given: 'a request with no Idempotency-Key header,', when: 'the endpoint is called,', then: 'it fails with 400 idempotency_key_required.' },
];

export const DEMO_DASH_STATS = [
  { value: '38', label: 'RUNS THIS WEEK' },
  { value: '21', label: 'SUGGESTIONS COMMITTED' },
  { value: '6', label: 'PULL REQUESTS OPEN' },
  { value: '4', label: 'RUNS SCHEDULED TONIGHT' },
];

export const DEMO_RECENT_RUNS = [
  { id: '#1042', item: 'PAY-214 Idempotency keys on the refund endpoint', trigger: 'Manual', result: 'Succeeded · Raptia recommended' },
  { id: '#1041', item: 'PAY-209 Split the settlement worker by provider', trigger: 'Scheduled', result: 'Committed · PR #317' },
  { id: '#1040', item: 'PAY-221 Webhook retries duplicate the refund event', trigger: 'Scheduled', result: 'Succeeded · Raptia recommended' },
  { id: '#1039', item: 'PAY-196 Card-network response codes on the receipt', trigger: 'Manual', result: 'Committed · PR #315' },
  { id: '#1038', item: 'PAY-188 Rotate the Stripe webhook secret', trigger: 'Scheduled', result: 'Failed · GitHub token expired' },
];
