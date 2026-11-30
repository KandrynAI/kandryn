import type { Metadata } from 'next';
import Link from 'next/link';
import Breadcrumbs from '@/components/marketing/Breadcrumbs';
import { INDUSTRY_LINKS } from '@/lib/nav';
import { PageHero, Section, CtaBlock, LinkRow, IllustrativeTag } from '@/components/marketing/ui';
import PilotScorecard from '@/components/marketing/PilotScorecard';

export const metadata: Metadata = {
  alternates: { canonical: '/resources/pilot-guide/' },
  title: 'Pilot Guide',
  description:
    'Evaluate Kandryn on one work item your team understands: what to bring, what to prepare, how to review the result, and how to decide together.',
};

const STEPS = [
  {
    h: 'Choose the work.',
    body:
      'One scoped item, the rule that defines it, one example with an expected result, and the two people who will review it. A request whose meaning is obvious from the ticket alone will not tell you much: the point is to see what Kandryn does with a rule written somewhere else.',
  },
  {
    h: 'Prepare the project.',
    body:
      'One tracker project bound to one repository. Credentials for both, held by a workspace admin or by each person. Model access for the generation agents. Optionally, the documents that define the rule, so the run can retrieve the passages that bear on the item.',
  },
  {
    h: 'Run and review.',
    body:
      'Start a run on the item. Examine the context it recorded, read the proposed change, run the checks you want, and note every correction a reviewer asks for. The corrections are the most useful thing a pilot produces.',
  },
  {
    h: 'Decide together.',
    body:
      'Compare the result with the criteria you agreed at the start. Record the decision and who made it. A pilot that ends without a written decision tends to be remembered differently by each person who was in the room.',
  },
];

export default function PilotGuidePage() {
  return (
    <>
      <PageHero
        eyebrow="Pilot"
        h1="Evaluate Kandryn on one work item your team understands."
        lead="Bring a request whose meaning depends on a rule written somewhere else. A useful pilot lets your team judge the context Kandryn identifies, the implementation it proposes, and the effort required to reach a decision."
      >
        <Breadcrumbs
          trail={[{ label: 'Resources', href: '/resources' }, { label: 'Pilot Guide' }]}
        />
      </PageHero>

      {/* The brief first. A team that can fill this in has a pilot; a team
          that cannot has a conversation to have before booking one. */}
      <Section h2="A sample pilot brief">
        <p className="lead-2">
          Six lines. If any of them is hard to write, that is the thing to settle before the pilot rather than
          during it.
        </p>
        <div className="panel panel-pad" style={{ marginTop: 'var(--space-6)' }}>
          <IllustrativeTag />
          <dl className="kv kv-wide" style={{ marginTop: 18 }}>
            <dt>The request</dt>
            <dd>Add review days to the claims operations report.</dd>
            <dt>The rule behind it</dt>
            <dd>Pause the review clock while requested documents are outstanding.</dd>
            <dt>Where the rule is written</dt>
            <dd>Claims operating guide, section 4.2.</dd>
            <dt>One example</dt>
            <dd>Two days in review, three waiting, one more in review should produce three review days across six elapsed days.</dd>
            <dt>Who settles disputes</dt>
            <dd>The claims operations lead, for the measure. The claims system owner, for the implementation.</dd>
            <dt>What we will compare it against</dt>
            <dd>How the last report change of this size went, agreed in writing before the run.</dd>
          </dl>
        </div>
      </Section>

      {/* Prerequisites, as a checklist, and only the verified ones. */}
      <Section quiet h2="What has to be in place">
        <p className="lead-2">
          Everything here is a prerequisite for the run itself. None of it is needed for a walkthrough, which
          requires nothing prepared.
        </p>
        <ul className="checklist">
          <li>One tracker project, in Jira or Azure Boards, with the item you intend to run on it.</li>
          <li>One repository, in GitHub or Azure Repos, that the project is bound to.</li>
          <li>Credentials for both, held by each person or by a workspace admin for the team.</li>
          <li>Two model API keys, so the run can prepare two proposals to compare rather than one.</li>
          <li>Permission for the repository credential to open a pull request, and to post a status check if you want the security gate.</li>
          <li>Optionally, the documents that define the rule, uploaded to the project so passages can be retrieved.</li>
        </ul>
        <p className="body-2" style={{ marginTop: 'var(--space-5)', maxWidth: '68ch' }}>
          Adding a brand-new file can fail on Azure Repos, and the security status check needs a pull request to
          attach to there. GitHub is the provider tested first on every release.
        </p>
      </Section>

      {/* Two roles, named separately, because a pilot with one of them is a
          demo. */}
      <Section h2="Two people, two different jobs">
        <div className="cols-2" style={{ marginTop: 'var(--space-6)' }}>
          <div>
            <div className="eyebrow">The business owner</div>
            <h3 className="h3" style={{ marginTop: 10 }}>Owns the rule</h3>
            <p className="body-2" style={{ marginTop: 10 }}>
              Settles what the measure or the policy means, confirms the expected result before the run, and judges
              the proposal against the acceptance example rather than against the code. They are also the person who
              answers the questions the run surfaces instead of resolving, which is most of the value in a first
              pilot.
            </p>
          </div>
          <div>
            <div className="eyebrow">The engineer</div>
            <h3 className="h3" style={{ marginTop: 10 }}>Owns the implementation</h3>
            <p className="body-2" style={{ marginTop: 10 }}>
              Checks that the change fits the repository, that it reads the fields the rule depends on, and that a
              test would fail if someone changed it back. They decide whether the proposal is a reasonable starting
              point, and what they had to correct is one of the numbers worth recording.
            </p>
          </div>
        </div>
      </Section>

      <Section h2="How a pilot runs">
        <ol style={{ display: 'grid', gap: 22, marginTop: 30 }}>
          {STEPS.map((s, i) => (
            <li key={s.h} className="panel panel-pad" style={{ display: 'grid', gridTemplateColumns: '44px minmax(0,1fr)', gap: 18 }}>
              <span
                aria-hidden="true"
                style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-accent)', paddingTop: 2 }}
              >
                {String(i + 1).padStart(2, '0')}
              </span>
              <div>
                <h3 className="h3">{s.h}</h3>
                <p className="body-2" style={{ marginTop: 8 }}>{s.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </Section>

      <Section quiet h2="Keep score">
        <p className="lead-2">
          Agree what you are measuring before the pilot starts. These six rows are enough, and the blank version is
          the one to fill in.
        </p>
        <div style={{ marginTop: 28 }}>
          <PilotScorecard />
        </div>
      </Section>

      <Section h2="Before you start">
        <p className="lead-2">
          A walkthrough needs nothing prepared: we screen-share a sample change and answer questions. A pilot needs
          the project and credentials above, because it runs on your own work item.
        </p>
        <LinkRow
          links={[
            { label: 'Lesson 3: evaluate a governed pilot', href: '/university/evaluate-a-governed-pilot' },
            { label: 'Trust & Security', href: '/trust/' },
            { label: 'Integrations', href: '/integrations' },
          ]}
        />
      </Section>

      {/* Industry-aware, as the brief asks: each link opens the pilot form
          with that industry already filled in and still editable. */}
      <Section quiet h2="Start the conversation about your own work item">
        <p className="lead-2">
          Pick the domain closest to yours and the form opens with it filled in. You can change it, and a walkthrough
          needs none of the prerequisites above.
        </p>
        <ul className="cols-3" style={{ marginTop: 'var(--space-6)' }}>
          {INDUSTRY_LINKS.map((i) => (
            <li key={i.href}>
              <Link
                href={`/contact?intent=pilot&industry=${encodeURIComponent(i.label)}`}
                className="card-link"
              >
                <span className="h3" style={{ display: 'block' }}>{i.label}</span>
                <span className="card-link-cue" style={{ display: 'block', marginTop: 8 }}>
                  Discuss a pilot &rarr;
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>

      <CtaBlock
        h2="Discuss a pilot."
        body="Bring a scoped request, its source rule, and an example of the expected result. We will discuss the project setup and how your team wants to evaluate the outcome."
        primary={{ label: 'Discuss a pilot', href: '/contact?intent=pilot' }}
        secondary={{ label: 'Request a walkthrough', href: '/contact?intent=walkthrough' }}
      />
    </>
  );
}
