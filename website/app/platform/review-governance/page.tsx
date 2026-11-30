import type { Metadata } from 'next';
import Breadcrumbs from '@/components/marketing/Breadcrumbs';
import { PageHero, Section, CtaBlock, LinkRow } from '@/components/marketing/ui';

export const metadata: Metadata = {
  alternates: { canonical: '/platform/review-governance/' },
  title: 'Review & Governance',
  description:
    'What business, engineering and security reviewers each inspect, which actions are automatic, which a person triggers, and who decides what merges.',
};

/**
 * Review and governance.
 *
 * The table is the page. Every other governance claim on the site is prose,
 * and prose is where "the security scan runs on every change" creeps in. A
 * row per action, with four columns that have to be filled in separately,
 * makes an overclaim visible as an empty cell.
 *
 * Every row is pinned to the claim ledger: rows k, l, m and n.
 */
const GOVERNANCE = [
  {
    action: 'Preparing a proposed change',
    automatic: 'Runs when a run is started, manually or on a schedule you set.',
    optional: 'A plan that scores as weak parks the run for a person to approve, edit or reject first.',
    triggered: 'A person starts the run, or the schedule they set does.',
    enforced: 'Nothing. No repository rule is involved yet.',
  },
  {
    action: 'Committing a proposal to a branch',
    automatic: 'Nothing happens on its own.',
    optional: 'Auto-commit, a per-run setting that is off unless someone turns it on, commits the top-ranked proposal to the run branch.',
    triggered: 'A person presses Commit on the proposal they chose.',
    enforced: 'Nothing. The branch is the run\'s own branch, never your default branch.',
  },
  {
    action: 'Post-commit code review',
    automatic: 'Nothing. It does not run by itself.',
    optional: 'None.',
    triggered: 'A person asks for it, on a change that has already been committed.',
    enforced: 'Nothing. It is advisory and reports to the run.',
  },
  {
    action: 'Security scan',
    automatic: 'Nothing. A run nobody follows up on has not been scanned.',
    optional: 'None.',
    triggered: 'A person asks for it, on a committed change.',
    enforced: 'It posts a status check. Your repository rules decide whether that check blocks a merge.',
  },
  {
    action: 'Runbook generation',
    automatic: 'Nothing.',
    optional: 'None.',
    triggered: 'A person asks for it, and chooses where it goes.',
    enforced: 'Nothing.',
  },
  {
    action: 'Merging',
    automatic: 'Never. Kandryn has no merge path in its code.',
    optional: 'None.',
    triggered: 'Your reviewers, in your repository.',
    enforced: 'Whatever your branch rules already require, unchanged.',
  },
];

const REVIEWERS = [
  {
    who: 'Business review',
    question: 'Does this do what we asked?',
    body: 'Compare the requested behavior and the acceptance criteria with the result. The acceptance example is stated in the language of the rule, with one input and the outcome the owner expects, so judging it does not require reading the change. Where the proposal flagged an ambiguity rather than resolving it, that is the thing to settle before accepting.',
  },
  {
    who: 'Engineering review',
    question: 'Does this fit, and would the test catch it breaking?',
    body: 'Inspect the selected proposal, the branch and the pull request through the process the team already runs. Nothing about the review changes: it is an ordinary pull request with an ordinary diff. What is added is the record of which material informed it, so a reviewer can tell whether the right rule was read.',
  },
  {
    who: 'Security review',
    question: 'When does a scan run, and when does its result block anything?',
    body: 'The scan runs when somebody asks for it, on a change that has already been committed. It posts a status check against the commit on GitHub, or against the pull request on Azure Repos. That check blocks a merge only once you require it in a GitHub ruleset or branch protection rule, or an Azure DevOps branch policy. Until you do, it reports and blocks nothing.',
  },
];

export default function ReviewGovernancePage() {
  return (
    <>
      <PageHero
        eyebrow="Platform"
        h1="See what informed a change and who decides what happens next."
        lead="A reviewer needs the original request, the relevant rule, and the proposed implementation. Kandryn brings those pieces into the team's existing review process and stops there."
      >
        <Breadcrumbs trail={[{ label: 'Platform' }, { label: 'Review & Governance' }]} />
      </PageHero>

      <Section h2="Three reviewers, three questions">
        <div className="cols-3" style={{ marginTop: 'var(--space-6)' }}>
          {REVIEWERS.map((r) => (
            <div key={r.who}>
              <div className="eyebrow">{r.who}</div>
              <h3 className="h3" style={{ marginTop: 10 }}>
                {r.question}
              </h3>
              <p className="body-2" style={{ marginTop: 10 }}>
                {r.body}
              </p>
            </div>
          ))}
        </div>
      </Section>

      {/* The table. Four columns that have to be filled in separately, so an
          action that does not happen on its own cannot be described as though
          it does. */}
      <Section
        quiet
        h2="What runs on its own, and what waits for a person"
        lead="One row per action. The second column is the one most often assumed: almost nothing on this page is automatic."
      >
        <div className="scroll-x" style={{ overflowX: 'auto', marginTop: 'var(--space-5)' }}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Action</th>
                <th scope="col">Automatic</th>
                <th scope="col">Optional setting</th>
                <th scope="col">Someone triggers it</th>
                <th scope="col">Enforced by your repository</th>
              </tr>
            </thead>
            <tbody>
              {GOVERNANCE.map((g) => (
                <tr key={g.action}>
                  <th scope="row" style={{ fontWeight: 700, color: 'var(--color-text)' }}>
                    {g.action}
                  </th>
                  <td>{g.automatic}</td>
                  <td>{g.optional}</td>
                  <td>{g.triggered}</td>
                  <td>{g.enforced}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="meta" style={{ marginTop: 'var(--space-4)', maxWidth: '82ch' }}>
          Auto-commit commits a proposal to the run&rsquo;s own branch. It is not a merge, it does not touch your default
          branch, and it does not change who approves. Kandryn creates branches, commits and pull requests, and
          nothing else.
        </p>
      </Section>

      <Section h2="Who decides what ships">
        <p className="lead-2">
          Your team. Kandryn opens a pull request on a branch of its own and stops, so the approval and the merge
          happen in the repository you already govern, under the rules you already have. There is no merge path in
          the product.
        </p>
        <p className="body-2" style={{ marginTop: 'var(--space-5)', maxWidth: '68ch' }}>
          The one thing it will overwrite is its own branch: re-running a work item and committing again moves that
          branch to the new commit. Anything else on it should live somewhere else.
        </p>
        <LinkRow
          links={[
            { label: 'Trust & Security', href: '/trust/' },
            { label: 'Review a change against requirements', href: '/use-cases/review-against-requirements' },
            { label: 'What goes into a run', href: '/platform/business-domain-context' },
          ]}
        />
      </Section>

      <CtaBlock
        h2="See the review your team would actually do."
        body="We will walk through a proposed change, the context recorded behind it, and the decisions each of your reviewers would make before anything merges."
        primary={{ label: 'Request a walkthrough', href: '/contact?intent=walkthrough' }}
        secondary={{ label: 'See the pilot guide', href: '/resources/pilot-guide' }}
      />
    </>
  );
}
