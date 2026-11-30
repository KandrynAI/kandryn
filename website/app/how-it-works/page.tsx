import type { Metadata } from 'next';
import Breadcrumbs from '@/components/marketing/Breadcrumbs';
import { PageHero, Section, CtaBlock, LinkRow } from '@/components/marketing/ui';
import ProductPreview from '@/components/home/ProductPreview';
import { HOW_SECTIONS, LIMITS } from '@/lib/site';

export const metadata: Metadata = {
  alternates: { canonical: '/how-it-works/' },
  title: 'How Kandryn Works',
  description:
    'A business request becomes a change your team can review, in five steps. The eight stages of a run sit underneath, grouped by what runs every time and what waits for you to ask.',
};

/**
 * The five steps a sponsor can follow, with the eight verified stages
 * underneath them in expandable detail.
 *
 * The stage copy itself is unchanged: it was checked against the running
 * product and re-writing it for the redesign would put accuracy at the
 * mercy of layout. What changed is the order it is read in.
 */
/**
 * Each step says four things separately: what goes in, what Kandryn does,
 * what a person decides, and what comes out. Keeping "what a person decides"
 * as its own field is the point. In a single paragraph it is the sentence
 * most easily lost, and it is the one a governance reviewer is reading for.
 */
const STEPS: {
  h: string;
  body: string;
  input: string;
  does: string;
  decides: string;
  output: string;
  stages: string[];
}[] = [
  {
    h: 'Select the work item and acceptance criteria.',
    body:
      'Point Kandryn at one scoped item on your board. Its acceptance criteria are what the run treats as governing, and what your reviewers judge the result against.',
    input: 'One work item from the tracker project you connected, with its acceptance criteria.',
    does: 'Reads the item and treats its acceptance criteria as governing for the run.',
    decides: 'Which item to run, and whether its criteria are clear enough to be judged against.',
    output: 'A run, queued against that item.',
    stages: ['01'],
  },
  {
    h: 'Assemble business and repository context.',
    body:
      'The run reads the parent story and initiative above the item, the repository files the change planner selects, and passages from documents your team uploaded. Where a background document and the acceptance criteria disagree, the criteria win.',
    input: 'The ancestor chain up to three levels, the repository index and stack profile, and any documents uploaded to the project.',
    does: 'Selects relevant files and retrieves passages that mention the same things as the item, then records what it used as identifiers and counts.',
    decides: 'Nothing yet, unless the plan scores as weak. Then the run parks and waits for a person to approve, edit or reject it before anything is generated.',
    output: 'A plan, and a context record a reviewer can read later.',
    stages: ['01'],
  },
  {
    h: 'Prepare and compare proposals where configured.',
    body:
      'Two generation agents attempt the same change independently, and a ranking agent scores them against each other. The second proposal depends on a second model key: with only one key saved, or if one agent fails, the run continues with a single candidate and records the failure.',
    input: 'The plan and the assembled context, given to both generation agents in the same form.',
    does: 'Generates independently, then scores and ranks. Both proposals stay on the run for comparison.',
    decides: 'Nothing. Ranking recommends; it does not select.',
    output: 'One or two proposals with a score and an explanation, plus a record of any agent that failed.',
    stages: ['02', '03'],
  },
  {
    h: 'Choose a change and open a pull request.',
    body:
      'Committing a proposal writes it to a branch of its own and opens a pull request. A run can be set to commit its top-ranked proposal automatically; that setting is off unless someone turns it on. Kandryn never merges.',
    input: 'The proposal a person chose, or the top-ranked one where auto-commit was turned on for that run.',
    does: 'Writes the change to the run\'s own branch and opens a pull request. It never writes to your default branch.',
    decides: 'Which proposal, and whether to commit at all. Auto-commit changes who presses the button, not who approves.',
    output: 'A branch, a commit and a pull request, in your repository.',
    stages: ['04'],
  },
  {
    h: 'Review the result and run available post-commit checks.',
    body:
      'Review, security scanning and runbook generation are separate actions, each triggered by a person on a committed run. A run nobody follows up on has had none of them.',
    input: 'A committed run, and whichever check somebody asks for.',
    does: 'Reviews the committed code against the criteria, scans it, or writes a runbook. None of the three runs on its own.',
    decides: 'Which checks to run, what to do about the findings, and whether to merge. The security check blocks a merge only where your repository rules require it.',
    output: 'A review, a status check, or a runbook, and a pull request your team decides on.',
    stages: ['05', '06', '07', '08'],
  },
];

const PHASE_LABEL: Record<string, string> = {
  run: 'Runs on every run',
  scheduled: 'Scheduling',
  ondemand: 'You trigger this',
};

export default function HowItWorksPage() {
  return (
    <>
      <PageHero
        eyebrow="Platform"
        h1="From a business request to a change your team can review."
        lead="Start with one scoped work item. Kandryn gathers relevant project context, prepares a proposed implementation, and carries the selected change into your existing review workflow."
      >
        <Breadcrumbs trail={[{ label: 'Platform' }, { label: 'How Kandryn Works' }]} />
      </PageHero>

      <Section h2="The five steps">
        <p className="lead-2">
          Underneath these are eight discrete stages. Four run on every run, one covers scheduling, and three do
          nothing until somebody asks for them. If one fails, the run records which, and nothing half-finished reaches
          your repository.
        </p>
        <ol style={{ display: 'grid', gap: 20, marginTop: 34 }}>
          {STEPS.map((step, i) => {
            const stages = HOW_SECTIONS.filter((s) => step.stages.includes(s.n));
            return (
              <li key={step.h} className="panel panel-pad">
                <div style={{ display: 'grid', gridTemplateColumns: '46px minmax(0,1fr)', gap: 18 }}>
                  <span aria-hidden="true" style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-accent)', paddingTop: 3 }}>
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <div>
                    <h3 className="h3">{step.h}</h3>
                    <p className="body-2" style={{ marginTop: 9 }}>{step.body}</p>

                    <dl className="step-parts">
                      <dt>In</dt>
                      <dd>{step.input}</dd>
                      <dt>Kandryn does</dt>
                      <dd>{step.does}</dd>
                      <dt>A person decides</dt>
                      <dd>{step.decides}</dd>
                      <dt>Out</dt>
                      <dd>{step.output}</dd>
                    </dl>

                    {stages.map((s) => (
                      <details className="disclose" key={s.n} style={{ marginTop: 14 }}>
                        <summary>
                          Stage {s.n}: {s.title}
                          {s.phase === 'ondemand' ? ' (you trigger this)' : ''}
                        </summary>
                        <div>
                          <p className="body-2">{s.body}</p>
                          <p
                            style={{
                              marginTop: 14,
                              fontSize: 11.5,
                              fontWeight: 700,
                              letterSpacing: '0.1em',
                              textTransform: 'uppercase',
                              color: 'var(--color-neutral-600)',
                            }}
                          >
                            {s.detailLabel} &middot; {PHASE_LABEL[s.phase] ?? s.phase}
                          </p>
                          <ul style={{ marginTop: 10, display: 'grid', gap: 8 }}>
                            {s.details.map((d) => (
                              <li key={d} className="body-2" style={{ paddingLeft: 16, position: 'relative' }}>
                                <span aria-hidden="true" style={{ position: 'absolute', left: 0, color: 'var(--color-accent)' }}>
                                  &bull;
                                </span>
                                {d}
                              </li>
                            ))}
                          </ul>
                        </div>
                      </details>
                    ))}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      </Section>

      <Section quiet h2="What it will not do">
        <p className="lead-2">
          The boundaries are the product. Each of these is something you can check rather than something you have to
          take on trust.
        </p>
        <div className="cols-3" style={{ marginTop: 32 }}>
          {LIMITS.map((l) => (
            <div key={l.title} className="panel panel-pad">
              <h3 className="h3">{l.title}</h3>
              <p className="body-2" style={{ marginTop: 9 }}>{l.body}</p>
            </div>
          ))}
        </div>
        <LinkRow
          links={[
            { label: 'Review & Governance', href: '/platform/review-governance' },
            { label: 'Trust & Security', href: '/trust/' },
          ]}
        />
      </Section>

      {/* The deeper technical sample. A different scenario from the claims
          example on the homepage and the industry pages, on purpose: this one
          is a payments change with two ranked proposals, so a reader meets the
          ranking and the scores somewhere other than the business story. */}
      <Section
        h2="A deeper sample, end to end."
        lead="A different scenario from the claims example elsewhere on this site: one payments story, two ranked proposals, and the pull request a commit would open. The project and the scores are fictional."
      >
        <ProductPreview />
      </Section>

      <CtaBlock
        h2="Easier to watch than to read about."
        body="We will run a sample change end to end and answer questions as they come up. Nothing to prepare."
        secondary={{ label: 'See the pilot guide', href: '/resources/pilot-guide' }}
      />
    </>
  );
}
