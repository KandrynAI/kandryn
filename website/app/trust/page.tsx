import type { Metadata } from 'next';
import { SECURITY_PRINCIPLES } from '@/lib/site';
import PageIndex, { type IndexItem } from '@/components/legal/PageIndex';

export const metadata: Metadata = {
  title: 'Trust & Security',
  description:
    'Security controls, data handling, compliance status, and sub-processor list for Kandryn enterprise customers.',
  alternates: { canonical: '/trust/' },
};

/* ── Local status colours (semantic, not brand palette) ───────────────────────
   green = live/verifiable · amber = in progress · grey = planned.
   A single semantic red is used only for HIGH data-sensitivity badges. */
const STATUS: Record<'green' | 'amber' | 'grey', string> = {
  green: '#1a7f4b',
  amber: '#9e6110',
  grey: '#647087',
};

/* The colour is a second channel, never the only one. Each row prints the
   word as well, so the table survives a monochrome print, a colour-blind
   reader and a screenshot pasted into a questionnaire. */
const STATUS_WORD: Record<'green' | 'amber' | 'grey', string> = {
  green: 'Live',
  amber: 'In progress',
  grey: 'Planned',
};

function Dot({ tone }: { tone: 'green' | 'amber' | 'grey' }) {
  return (
    <span
      aria-hidden
      style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: STATUS[tone] }}
    />
  );
}

function StatusBadge({ label, tone }: { label: string; tone: 'green' | 'amber' | 'grey' }) {
  return (
    <span className="tag" style={{ background: STATUS[tone], color: '#ffffff' }}>
      {label}
    </span>
  );
}

function SensBadge({ level }: { level: string }) {
  const map: Record<string, string> = {
    HIGH: '#b23a2f',
    MEDIUM: '#9e6110',
    LOW: '#647087',
    'LOW–MEDIUM': '#9e6110',
  };
  return (
    <span className="tag" style={{ background: map[level] ?? '#647087', color: '#ffffff', whiteSpace: 'nowrap' }}>
      {level}
    </span>
  );
}

function Kicker({ children }: { children: React.ReactNode }) {
  return (
    <div className="kicker" style={{ marginBottom: 16 }}>
      {children}
    </div>
  );
}

/* This page carried its own type scale, weight 900 against the site's 800,
   a 760px measure against 660, which is why it read as a different site.
   Both now delegate to the shared classes. */
function H2({ children }: { children: React.ReactNode }) {
  return <h2 className="h-2">{children}</h2>;
}

function Sub({ children }: { children: React.ReactNode }) {
  return <p className="lead">{children}</p>;
}

// ── Section 1 data ───────────────────────────────────────────────────────────
type TrustRow = { tone: 'green' | 'amber' | 'grey'; control: string; status: string; anchor: string; link: string };
const TRUST_ROWS: TrustRow[] = [
  { tone: 'green', control: 'Data isolation', status: 'Every query is filtered by user; team-scoped resources additionally check team membership before returning anything.', anchor: '#access-control', link: 'Access control' },
  { tone: 'green', control: 'Encryption in transit', status: 'TLS 1.2+ enforced on all API and database connections.', anchor: '#infrastructure', link: 'Infrastructure' },
  { tone: 'green', control: 'Encryption at rest', status: 'AES-256 disk encryption on all database storage (AWS RDS via Supabase). Integration credentials are additionally encrypted at the application layer with AES-256-GCM before they are written.', anchor: '#infrastructure', link: 'Infrastructure' },
  { tone: 'green', control: 'Audit log', status: 'Full action log. Admin-only. 30–365 days by plan. CSV export.', anchor: '#audit-log', link: 'Audit log' },
  { tone: 'green', control: 'AI model transparency', status: 'Named models disclosed. Customer API keys. No training on your data.', anchor: '#ai-and-models', link: 'AI and models' },
  { tone: 'green', control: 'Human-approved commits', status: 'No commit without an explicit click. Optional auto-commit is off by default; Kandryn never merges.', anchor: '#ai-and-models', link: 'AI and models' },
  { tone: 'green', control: 'Security scanning', status: 'Aegis scans committed code for OWASP Top 10 (2021) on request (fail-closed) and posts a kandryn/security check, a commit status on GitHub and a pull request status on Azure Repos. It blocks a merge once you require that check in a branch protection rule, ruleset or branch policy.', anchor: '#ai-and-models', link: 'AI and models' },
  { tone: 'green', control: 'Sub-processor list', status: 'All processors named with data category and region.', anchor: '#sub-processors', link: 'Sub-processors' },
  { tone: 'green', control: 'US data residency', status: 'All storage and processing in US East (AWS us-east-1).', anchor: '#infrastructure', link: 'Infrastructure' },
  { tone: 'amber', control: 'SSO / SAML', status: 'In progress. Target: Q4 2026. Okta and Azure AD.', anchor: '#access-control', link: 'Access control' },
  { tone: 'amber', control: 'MFA enforcement', status: 'Available via Clerk. Enforcement for Enterprise: Q4 2026.', anchor: '#access-control', link: 'Access control' },
  { tone: 'amber', control: 'Penetration test', status: 'Scheduled. Target completion: Q4 2026.', anchor: '#compliance', link: 'Compliance' },
  { tone: 'green', control: 'Data retention policy', status: 'Automated. Nightly purge against each team\u2019s plan window (30\u2013365 days), with a per-team override.', anchor: '#data-handling', link: 'Data handling' },
  { tone: 'grey', control: 'SOC 2 Type II', status: 'In progress. Observation period begins Q4 2026.', anchor: '#compliance', link: 'Compliance' },
  { tone: 'grey', control: 'ISO 27001', status: 'Planned. EU expansion phase.', anchor: '#compliance', link: 'Compliance' },
];

// ── Section 2 data ───────────────────────────────────────────────────────────
type DataCard = { title: string; sens: string; rows: [string, React.ReactNode][] };
const DATA_CARDS: DataCard[] = [
  {
    title: 'Work item content',
    sens: 'LOW–MEDIUM',
    rows: [
      ['What', 'Work item titles, descriptions, acceptance criteria'],
      ['Source', 'Jira / Azure DevOps'],
      ['Stored by Kandryn', 'Metadata only (title, status, AC count)'],
      ['Sent to AI', 'Yes: included in the case file per run'],
    ],
  },
  {
    title: 'Source code (selected files)',
    sens: 'HIGH',
    rows: [
      ['What', 'The files the change planner selects as relevant to the work item, capped at ten per run. Without a plan, retrieval falls back to five files by keyword, or eight via the Graphify knowledge graph. The planner is also shown the directory listing: file names only, capped at 600.'],
      ['Source', 'GitHub / Azure Repos'],
      ['Stored by Kandryn', <><strong>Not stored.</strong> Read at run time, sent to agents, discarded.</>],
      ['Sent to AI', 'Yes: the file sections selected for the run'],
    ],
  },
  {
    title: 'Run metadata',
    sens: 'LOW',
    rows: [
      ['What', 'Run status, timestamps, agent scores, PR URLs, commit hashes, Synthesia scores, Aegis findings (structured, not raw code)'],
      ['Source', 'Generated by Kandryn'],
      ['Stored by Kandryn', 'Yes: in Supabase PostgreSQL'],
      ['Sent to AI', 'No'],
    ],
  },
  {
    title: 'Credentials',
    sens: 'HIGH',
    rows: [
      ['What', 'API tokens for Jira, GitHub, Azure DevOps, Confluence, Notion'],
      ['Source', 'User-provided'],
      ['Stored by Kandryn', 'Yes: per-user, in Supabase. TLS in transit.'],
      ['Sent to AI', <><strong>Never.</strong> Credentials are never included in any AI prompt.</>],
      ['Logged', <><strong>Never.</strong> Credential values are never written to any log.</>],
    ],
  },
  {
    title: 'User accounts',
    sens: 'MEDIUM',
    rows: [
      ['What', 'Email address, name, OAuth identity'],
      ['Source', 'Sign-up'],
      ['Stored by Kandryn', 'Via Clerk (authentication provider)'],
      ['Sent to AI', 'No'],
    ],
  },
  {
    title: 'Audit log',
    sens: 'MEDIUM',
    rows: [
      ['What', 'Action names, timestamps, IP addresses, entity IDs'],
      ['Source', 'Generated by Kandryn'],
      ['Stored by Kandryn', 'Yes: 30–365 days depending on plan'],
      ['Sent to AI', 'No'],
    ],
  },
];

// ── Section 3 data ───────────────────────────────────────────────────────────
const MODEL_ROWS = [
  ['Raptia', 'claude-sonnet-4-5', 'Anthropic', 'Code generation', 'Work item + selected code files + stack profile'],
  ['Fovea', 'gpt-4o', 'OpenAI', 'Code generation', 'Same case file as Raptia, run in parallel'],
  ['Synthesia', 'claude-sonnet-4-5', 'Anthropic', 'Ranking', 'Both suggestions + AC + stack profile'],
  ['Veria', 'claude-sonnet-4-5', 'Anthropic', 'Code review', 'Committed code + acceptance criteria'],
  ['Aegis', 'claude-fable-5 · claude-opus-5 under zero data retention', 'Anthropic', 'Security scanning', 'One changed file per request, with no other repo context'],
];

// ── Section 5 data ───────────────────────────────────────────────────────────
const INFRA_ROWS = [
  ['Application hosting', 'Vercel', 'US East (AWS/CF)', 'SOC 2 Type II', 'All application traffic'],
  ['Database', 'Supabase', 'AWS us-east-1', 'SOC 2 Type II', 'All stored data'],
  ['Authentication', 'Clerk', 'US', 'SOC 2 Type II', 'User accounts + sessions'],
  ['Email', 'Resend', 'US', 'SOC 2 Type II', 'Run notifications'],
  ['Graphify microservice', 'Railway', 'US', 'None stated', 'Repository clone at index time (discarded)'],
  ['AI inference (primary)', 'Anthropic', 'US', 'None stated', 'Code + work item content'],
  ['AI inference (secondary)', 'OpenAI', 'US', 'SOC 2 Type II', 'Code + work item content'],
];

// ── Section 6 data ───────────────────────────────────────────────────────────
/**
 * Mirrors AUDIT_ACTIONS in shared/types/auditLog.ts.
 *
 * The previous list predated the override, confidence-gate and baseline-scan
 * work, so it was missing every event a compliance reviewer would look for
 * first, including a security gate being overridden by an admin.
 */
const AUDIT_EVENTS = [
  'User sign-in and sign-out',
  'Credential saved or deleted: key name only, never the value',
  'Team credential saved or deleted',
  'Project created, updated, deleted or synced',
  'Repository connected or removed',
  'Run triggered, scheduled, canceled or failed',
  'Suggestion committed: agent name and score recorded',
  'Change plan generated, edited, regenerated or failed',
  'Plan file added or removed by a reviewer',
  'Parked plan approved or rejected at the confidence gate',
  'Suggestion committed past a failed coherence gate, recorded as an override',
  'Aegis security scan completed, gate decision and finding counts',
  'Aegis security gate overridden by an admin, with the reason they gave',
  'Security finding pushed to tracker, and remediation runs started',
  'Baseline scan started, completed, acknowledged or pushed',
  'Veria review run · Narratia runbook generated and pushed',
  'Team member invited, joined, removed, or role changed',
  'Tests generated, committed or pushed to the tracker',
];

// ── Section 7 data ───────────────────────────────────────────────────────────
const SUBPROC_ROWS = [
  ['Supabase (PostgreSQL)', 'Database', 'Work items, runs, scores, and integration credentials, the credentials held as AES-256-GCM ciphertext rather than readable values', 'US East', 'SOC 2 Type II'],
  ['Clerk', 'Authentication', 'Email, name, OAuth identity, session tokens', 'US', 'SOC 2 Type II'],
  ['Anthropic', 'AI inference', 'Work item content + selected code file sections', 'US', 'Your own account terms: Kandryn calls with your key'],
  ['OpenAI', 'AI inference', 'Work item content + selected code file sections', 'US', 'SOC 2 Type II · your own account terms'],
  ['Vercel', 'Application hosting', 'All application traffic (no persistent storage)', 'US', 'SOC 2 Type II'],
  ['Resend', 'Email', 'Email address + run outcome summary', 'US', 'SOC 2 Type II'],
  ['Railway', 'Graphify service', 'Repository clone at index time (no persistent storage)', 'US', 'None stated'],
  ['Atlassian (Jira / Confluence)', 'PLM sync and docs, when connected', 'Work item titles/descriptions; runbooks, if published to Confluence', 'Per customer instance', 'SOC 2 · ISO 27001'],
  ['Microsoft (Azure DevOps / Repos)', 'PLM and source, when connected', 'Work items, and repository code when Azure is the connected Git provider', 'Per customer tenant', 'SOC 2 · ISO 27001'],
  ['Notion', 'Docs, when connected', 'Runbooks, if published to Notion', 'US', 'SOC 2 Type II'],
];

const TRUST_INDEX: IndexItem[] = [
  { id: 'who-does-what', label: 'Who does what' },
  { id: 'status', label: 'Control status' },
  { id: 'boundaries', label: 'Boundaries' },
  { id: 'data-handling', label: 'Data handling' },
  { id: 'ai-and-models', label: 'AI processing' },
  { id: 'access-control', label: 'Access control' },
  { id: 'infrastructure', label: 'Infrastructure' },
  { id: 'audit-log', label: 'Audit records' },
  { id: 'sub-processors', label: 'Sub-processors' },
  { id: 'compliance', label: 'Assurance status' },
];

export default function TrustPage() {
  return (
    <>
      {/* ═══ SECTION 1: TRUST STATUS ═══════════════════════════════════════ */}
      <header style={{ borderBottom: '1px solid var(--color-divider)', paddingTop: 'clamp(46px, 6vw, 84px)', paddingBottom: 'clamp(32px, 4vw, 48px)' }}>
        <div className="container">
        <h1 className="h1-inner" style={{ fontSize: 56, fontWeight: 700, letterSpacing: '-0.022em', lineHeight: 1.02 }}>
          Security controls, stated plainly.
        </h1>
        <p style={{ fontSize: 18, lineHeight: 1.6, color: 'var(--color-neutral-800)', marginTop: 22, maxWidth: 760, textWrap: 'pretty' }}>
          For security teams conducting vendor assessments. Everything Kandryn holds, touches, and refuses to do,
          with honest status on what is live, what is in progress, and what is not yet built.
        </p>
        <p style={{ fontFamily: 'var(--font-mono), monospace', fontSize: 12, color: 'var(--color-neutral-600)', marginTop: 18 }}>
          Last reviewed: September 2026
        </p>
        {/* The contact belongs at the top. A reviewer working through a
            questionnaire should not have to read the whole page to find out
            where to send the question the page did not answer. */}
        <p style={{ marginTop: 20, fontSize: 15, lineHeight: 1.6, color: 'var(--color-neutral-800)' }}>
          Security questions, vulnerability reports, or a request for our security controls documentation:{' '}
          <a href="mailto:security@kandryn.com" style={{ color: 'var(--color-accent)', fontWeight: 700 }}>
            security@kandryn.com
          </a>
          . We respond within one business day.
        </p>
        </div>
      </header>

      <div className="container doc-layout">
        <PageIndex items={TRUST_INDEX} />
        <div>

      {/* Four questions a reviewer asks before reading any table. Each answer
          is checkable in the product, and none of them restates a compliance,
          staff-access, model or sub-processor claim from further down. */}
      <section id="who-does-what" className="sec">
        <H2>Who does what</H2>
        <div style={{ marginTop: 18, maxWidth: 820 }}>
          {[
            ['Who can commit a change', 'A person, by pressing Commit on a run. A run can be set to commit its top-ranked suggestion automatically; that setting is off unless someone turns it on.'],
            ['Who can merge it', 'Your reviewers, under your rules. Kandryn opens a pull request on a branch named task/<id>, never writes to your default branch, and never merges anything.'],
            ['When the security scan runs', 'When someone asks for it, on a change that has already been committed. It is not automatic, and a run nobody follows up on has not been scanned.'],
            ['When its result blocks a merge', 'Only once you require the kandryn/security check in a GitHub ruleset or an Azure Repos branch policy. Until you do, the check reports its findings and blocks nothing.'],
          ].map(([q, a]) => (
            <div
              key={q}
              className="trust-qa"
              style={{ padding: '14px 0', borderBottom: '1px solid var(--color-neutral-300)' }}
            >
              <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--color-text)' }}>{q}</div>
              <div style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-800)' }}>{a}</div>
            </div>
          ))}
        </div>
      </section>

      <section id="status" className="sec">
        <H2>Control status</H2>
        <Sub>
          Fifteen controls, each with its current status in words as well as colour, and a link to the section that
          explains it. This is the table to screenshot for a vendor questionnaire.
        </Sub>
        {/* A real table, with real column headers and a caption. It was a div
            grid, which meant a screen reader read fifteen rows of
            unassociated text and a questionnaire reviewer tabbing through it
            got no column context at all. */}
        <div className="scroll-x" style={{ overflowX: 'auto', marginTop: 24 }}>
          <table className="table trust-table">
            <caption className="visually-hidden">
              Kandryn control status: each control, whether it is live, in progress or planned, and where it is
              described in detail.
            </caption>
            <thead>
              <tr>
                <th scope="col">Status</th>
                <th scope="col">Control</th>
                <th scope="col">What is in place today</th>
                <th scope="col">Detail</th>
              </tr>
            </thead>
            <tbody>
              {TRUST_ROWS.map((r) => (
                <tr key={r.control}>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <Dot tone={r.tone} />{' '}
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: STATUS[r.tone] }}>
                      {STATUS_WORD[r.tone]}
                    </span>
                  </td>
                  <th scope="row" style={{ fontWeight: 700, color: 'var(--color-text)' }}>
                    {r.control}
                  </th>
                  <td>{r.status}</td>
                  <td>
                    <a href={r.anchor} style={{ fontWeight: 700, color: 'var(--color-accent)', whiteSpace: 'nowrap' }}>
                      {r.link}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="meta" style={{ marginTop: 16, maxWidth: '82ch' }}>
          Live means in place and verifiable today. In progress carries a target date. Planned is not built. The word
          is the status; the colour repeats it. We update this table when a status changes.
        </p>
      </section>

      {/* ═══ SECTION 1b: BOUNDARIES ════════════════════════════════════════
          Folded in from /security, which had become a thinner second
          governance page: its processor table was a strict subset of the
          sub-processor table below, but these seven boundary statements were
          the one thing it said that this page did not. /security now redirects
          here. */}
      <section id="boundaries" className="sec">
        <Kicker>Boundaries</Kicker>
        <H2>
          What it will not do, and why you can check.
        </H2>
        <Sub>
          The controls above say what is in place. These say what Kandryn is architecturally unable to do. Each one is
          observable from your own repository and tracker rather than taken on trust.
        </Sub>
        <div className="cellgrid grid-2 stack-1" style={{ marginTop: 28 }}>
          {SECURITY_PRINCIPLES.map((p, i) => (
            <div key={p.title} className={i === SECURITY_PRINCIPLES.length - 1 ? 'cell-wide' : undefined}>
              <div className="h-4">{p.title}</div>
              <p className="prose" style={{ marginTop: 8 }}>{p.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ═══ SECTION 2: DATA HANDLING ══════════════════════════════════════ */}
      <section id="data-handling" className="sec">
        <Kicker>Data handling</Kicker>
        <H2>
          What Kandryn processes on your behalf.
        </H2>
        <div
          className="cellgrid grid-3 stack-1"
          style={{ marginTop: 28 }}
        >
          {DATA_CARDS.map((card) => (
            <div key={card.title}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                <div style={{ fontSize: 17, fontWeight: 700, letterSpacing: '-0.01em' }}>{card.title}</div>
                <SensBadge level={card.sens} />
              </div>
              <dl style={{ marginTop: 14, display: 'grid', gap: 10 }}>
                {card.rows.map(([k, v]) => (
                  <div key={k}>
                    <dt style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--color-neutral-600)' }}>
                      {k}
                    </dt>
                    <dd style={{ margin: '3px 0 0', fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-800)' }}>{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 32, borderLeft: '2px solid var(--color-accent)', padding: '16px 20px', background: 'var(--color-accent-100)' }}>
          <div style={{ fontSize: 13, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--color-accent-700)', marginBottom: 8 }}>
            What Kandryn never processes
          </div>
          <p style={{ fontSize: 15, lineHeight: 1.6, color: 'var(--color-text)', margin: 0, maxWidth: 820 }}>
            Kandryn does not process end-user PII, financial records, healthcare data, production database contents,
            or any data outside the software development workflow. It has no access to your environment variables or
            your GitHub Actions secrets. Those are not repository contents, and no token Kandryn holds can read them.
            A secret committed into the repository itself is a file like any other, and could be selected as context
            like any other; Aegis flags hardcoded credentials when it scans a change.
          </p>
        </div>
        <div style={{ marginTop: 20, borderLeft: '2px solid var(--color-divider)', padding: '16px 20px' }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--color-neutral-600)', marginBottom: 8 }}>
            Deletion on offboarding
          </div>
          <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-800)', margin: 0, maxWidth: 820 }}>
            Within 30 days of contract termination, customer data, work items, change plans, generated code, and run
            history, is deleted from Kandryn systems. Audit-log records are deleted on the same schedule unless a
            longer retention period has been contractually agreed. Selected source-code file sections are read at run
            time and discarded, not retained (see Data handling above).
          </p>
        </div>
      </section>

      {/* ═══ SECTION 3: AI AND MODELS ══════════════════════════════════════ */}
      <section id="ai-and-models" className="sec">
        <Kicker>AI and models</Kicker>
        <H2>
          Which models run. What they see. What they never touch.
        </H2>
        <Sub>
          Kandryn is an AI orchestration layer, not an AI model. We use established model providers via their
          enterprise APIs. Here is exactly what runs and why.
        </Sub>

        <div className="scroll-x" style={{ overflowX: 'auto', marginTop: 28 }}>
          <table className="table">
            <thead>
              <tr>
                <th>Agent</th>
                <th>Model</th>
                <th>Provider</th>
                <th>Purpose</th>
                <th>What it receives</th>
              </tr>
            </thead>
            <tbody>
              {MODEL_ROWS.map((row) => (
                <tr key={row[0]}>
                  <td style={{ fontWeight: 700, color: 'var(--color-text)', whiteSpace: 'nowrap' }}>{row[0]}</td>
                  <td style={{ fontFamily: 'var(--font-mono), monospace', whiteSpace: 'nowrap' }}>{row[1]}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{row[2]}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{row[3]}</td>
                  <td>{row[4]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="grid-3 stack-1" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 24, marginTop: 36 }}>
          {[
            {
              t: 'No training on your data',
              b: 'Kandryn does not train any AI model, and holds no model-provider contract on your behalf. Every call uses the keys you saved, so the terms, the retention settings and the usage all sit on your own Anthropic and OpenAI accounts. One consequence is worth stating plainly: the default security model requires 30-day retention and is unavailable to organisations configured for zero data retention, so Aegis falls back to a model that is not retention-gated.',
            },
            {
              t: 'Your keys, your quota',
              b: 'Every API call is made using the customer’s own Anthropic and OpenAI API keys, stored per-user and never shared. You see the usage in your own Anthropic/OpenAI dashboards. Kandryn does not proxy or aggregate model costs.',
            },
            {
              t: 'Model change notice',
              b: 'If Kandryn changes the model used for any agent that affects code-generation output, customers receive 30 days’ written notice before the change takes effect. The model that produced a result is recorded on every suggestion and on every security scan.',
            },
          ].map((blk) => (
            <div key={blk.t}>
              <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: '-0.01em' }}>{blk.t}</div>
              <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-800)', marginTop: 10 }}>{blk.b}</p>
            </div>
          ))}
        </div>

        <div style={{ marginTop: 36, borderLeft: '2px solid var(--color-accent)', padding: '18px 22px', background: 'var(--color-accent-100)' }}>
          <p style={{ fontSize: 16, lineHeight: 1.6, color: 'var(--color-text)', margin: 0, maxWidth: 860 }}>
            By default, no code is committed to your repository without explicit developer action. Kandryn presents
            two competing suggestions and a ranked recommendation; the developer chooses which to commit, then clicks. An
            optional per-run auto-commit setting, off by default, commits the top-ranked suggestion automatically only
            when you enable it. Kandryn never merges, and never writes to your default branch. Re-committing a work
            item does move its own task/&lt;id&gt; branch to the new commit, so treat that branch as Kandryn&rsquo;s.
          </p>
        </div>
      </section>

      {/* ═══ SECTION 4: ACCESS CONTROL ═════════════════════════════════════ */}
      <section id="access-control" className="sec">
        <Kicker>Access control</Kicker>
        <H2>
          Who can reach what, and how it is enforced.
        </H2>
        <div className="grid-3 stack-1" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 32, marginTop: 28 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>Authentication (today)</div>
            <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-800)', marginTop: 10 }}>
              Email / password or OAuth via Clerk. MFA available (TOTP). MFA enforcement for the Enterprise plan: Q4 2026.
              Session management: Clerk-managed, with token expiry and refresh.
            </p>
            <div style={{ marginTop: 14 }}>
              <StatusBadge label="IN PROGRESS" tone="amber" />
              <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-800)', marginTop: 10 }}>
                SSO and SAML 2.0 for Okta, Azure AD and Google Workspace. Target: Q4 2026.
              </p>
            </div>
          </div>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>Authorisation</div>
            <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-800)', marginTop: 10 }}>
              Every API endpoint requires authentication. Every database query is scoped to the authenticated user&rsquo;s
              ID. Team admins see team data; members see their own runs. No endpoint accepts a userId parameter from the
              request body. It is always derived server-side from the authenticated session.
            </p>
            <pre
              className="scroll-x"
              style={{
                marginTop: 12,
                background: 'var(--color-text)',
                color: '#e6ecf5',
                padding: '14px 16px',
                fontSize: 12,
                lineHeight: 1.6,
                overflowX: 'auto',
              }}
            >
{`// Every run query, representative example
where: and(
  eq(runs.userId, req.userId),  // always server-set
  eq(runs.projectId, projectId)
)`}
            </pre>
          </div>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>Staff access</div>
            <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-800)', marginTop: 10 }}>
              Two named individuals (co-founders) have Supabase database access, protected by MFA. No other staff have
              database access. There is no Kandryn admin UI for viewing customer data. Supabase infrastructure access
              logs are maintained by Supabase (SOC 2 Type II certified).
            </p>
          </div>
        </div>
      </section>

      {/* ═══ SECTION 5: INFRASTRUCTURE ═════════════════════════════════════ */}
      <section id="infrastructure" className="sec">
        <Kicker>Infrastructure</Kicker>
        <H2>Where every byte lives.</H2>
        <Sub>
          All primary storage and processing is in the United States. No data is transferred to or stored in EU regions.
        </Sub>
        <div className="scroll-x" style={{ overflowX: 'auto', marginTop: 28 }}>
          <table className="table">
            <thead>
              <tr>
                <th>Component</th>
                <th>Provider</th>
                <th>Region</th>
                <th>Certification</th>
                <th>Data category</th>
              </tr>
            </thead>
            <tbody>
              {INFRA_ROWS.map((row) => (
                <tr key={row[0]}>
                  <td style={{ fontWeight: 700, color: 'var(--color-text)' }}>{row[0]}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{row[1]}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{row[2]}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{row[3]}</td>
                  <td>{row[4]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-800)', marginTop: 20, maxWidth: 820 }}>
          The Graphify microservice clones the repository to a temporary directory, extracts the knowledge graph, and
          discards the checkout. It has no persistent storage. Kandryn stores only the resulting graph (file paths
          and symbol names), never file contents, and no code content is stored outside Supabase.
        </p>
        <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-800)', marginTop: 12, maxWidth: 820 }}>
          <strong>EU customers (future):</strong> EU data residency is on our roadmap for 2027. Customers requiring EU
          storage should contact us to discuss timeline.
        </p>
      </section>

      {/* ═══ SECTION 6: AUDIT LOG ══════════════════════════════════════════ */}
      <section id="audit-log" className="sec">
        <Kicker>Audit log</Kicker>
        <H2>
          Every significant action, recorded. Admin-only.
        </H2>
        <div className="grid-2 stack-1" style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: 40, marginTop: 28 }}>
          <div>
            <p style={{ fontSize: 15, lineHeight: 1.6, color: 'var(--color-neutral-800)' }}>
              The audit log records all of the following with timestamp, user ID, IP address, and relevant metadata:
            </p>
            <div className="grid-2 stack-1" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', columnGap: 24, rowGap: 2, marginTop: 16 }}>
              {AUDIT_EVENTS.map((e) => (
                <div key={e} style={{ fontSize: 13.5, lineHeight: 1.6, color: 'var(--color-neutral-800)', padding: '6px 0', borderBottom: '1px solid var(--color-neutral-200)' }}>
                  <span aria-hidden="true" style={{ color: 'var(--color-accent)', marginRight: 8 }}>&bull;</span>
                  {e}
                </div>
              ))}
            </div>
          </div>
          <div>
            <dl style={{ display: 'grid', gap: 12 }}>
              {[
                ['Who can access', 'Team admins only'],
                ['Where', 'Settings → Audit log'],
                ['Formats', 'In-app filterable view + CSV export'],
                ['Filters', 'Action type, team member, date range'],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--color-neutral-600)' }}>{k}</dt>
                  <dd style={{ margin: '2px 0 0', fontSize: 14, color: 'var(--color-neutral-800)' }}>{v}</dd>
                </div>
              ))}
            </dl>
            <div style={{ marginTop: 18, fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--color-neutral-600)' }}>
              Retention by plan
            </div>
            <div style={{ marginTop: 8 }}>
              {[
                ['Free', '30 days'],
                ['Pro / Max', '90 days'],
                ['Enterprise', '365 days'],
              ].map(([k, v]) => (
                <div key={k} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, padding: '6px 0', borderBottom: '1px solid var(--color-neutral-200)' }}>
                  <span style={{ color: 'var(--color-neutral-800)' }}>{k}</span>
                  <span style={{ fontFamily: 'var(--font-mono), monospace', color: 'var(--color-text)' }}>{v}</span>
                </div>
              ))}
            </div>
            <p style={{ fontSize: 13, lineHeight: 1.6, color: 'var(--color-neutral-700)', marginTop: 16 }}>
              Credential values are never logged, only key names. Audit rows are immutable. There is no delete or update
              endpoint for audit log entries.
            </p>
          </div>
        </div>
      </section>

      {/* ═══ SECTION 7: SUB-PROCESSORS ═════════════════════════════════════ */}
      <section id="sub-processors" className="sec">
        <Kicker>Sub-processors</Kicker>
        <H2>
          Every third party that touches your data.
        </H2>
        <Sub>Kandryn does not sell data to any third party. Sub-processors are used only to deliver the product.</Sub>
        <div className="scroll-x" style={{ overflowX: 'auto', marginTop: 28 }}>
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Purpose</th>
                <th>Data received</th>
                <th>Location</th>
                <th>Their certification</th>
              </tr>
            </thead>
            <tbody>
              {SUBPROC_ROWS.map((row) => (
                <tr key={row[0]}>
                  <td style={{ fontWeight: 700, color: 'var(--color-text)', whiteSpace: 'nowrap' }}>{row[0]}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{row[1]}</td>
                  <td>{row[2]}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{row[3]}</td>
                  <td>{row[4]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-800)', marginTop: 20, maxWidth: 820 }}>
          Credentials (Jira tokens, GitHub PATs, Azure DevOps tokens) are stored in Supabase only. They are never sent to
          Anthropic, OpenAI, Resend, Railway, or any other sub-processor.
        </p>
        <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-700)', marginTop: 12 }}>
          Last updated: August 2026. We notify customers of material sub-processor changes with 30 days&rsquo; notice.
        </p>
        <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-800)', marginTop: 12 }}>
          Questions about sub-processors or to request a copy of our DPA:{' '}
          <a href="mailto:security@kandryn.com" style={{ color: 'var(--color-accent)', fontWeight: 700 }}>
            security@kandryn.com
          </a>
        </p>
      </section>

      {/* ═══ SECTION 8: COMPLIANCE STATUS ══════════════════════════════════ */}
      <section id="compliance" className="sec">
        <Kicker>Compliance status</Kicker>
        <H2>
          Where we are. Where we are going.
        </H2>
        <Sub>
          We do not claim certifications we do not have. Here is the honest status of each compliance programme.
        </Sub>
        <div className="cellgrid grid-2 stack-1" style={{ marginTop: 28 }}>
          {[
            { t: 'SOC 2 Type II', badge: ['IN PROGRESS', 'amber'] as const, b: 'We have engaged a compliance automation platform and begun the readiness assessment. The observation period for Type II certification begins Q4 2026. Expected completion: mid-2027. Enterprise customers can request our current security controls documentation as a bridge.' },
            { t: 'Penetration Test', badge: ['SCHEDULED', 'amber'] as const, b: 'An external penetration test of the Kandryn web application and API is scheduled for Q4 2026. We will publish the test scope, date, and findings summary upon completion.' },
            { t: 'CCPA (California)', badge: ['COMPLIANT', 'green'] as const, b: 'Kandryn does not process California consumer personal data (end-user PII). Developer accounts are covered under our privacy policy. Kandryn operates as a service provider under CCPA: data is processed on your behalf, not for our own commercial purposes.' },
            { t: 'ISO 27001', badge: ['PLANNED', 'grey'] as const, b: 'ISO 27001 certification is planned as part of our EU expansion programme. We will begin this process after SOC 2 Type II is complete.' },
          ].map((blk) => (
            <div key={blk.t}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                <div style={{ fontSize: 18, fontWeight: 600, lineHeight: 1.25, letterSpacing: '-0.008em' }}>{blk.t}</div>
                <StatusBadge label={blk.badge[0]} tone={blk.badge[1]} />
              </div>
              <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-800)', marginTop: 12 }}>{blk.b}</p>
            </div>
          ))}
        </div>

        {/* Security contact */}
        {/* The deeper blue, not the link blue. Its supporting lines are
            --color-accent-200, which measured 4.32:1 on the link blue and
            3.94:1 on the teal before it, so both were below AA. On this
            ground they are 6.44:1 and the heading is 8.74:1. */}
        <div style={{ marginTop: 40, background: 'var(--color-action)', color: '#ffffff', padding: '28px 32px' }}>
          <p style={{ fontSize: 16, lineHeight: 1.6, margin: 0 }}>
            Security questions, vulnerability reports, or to request our security controls documentation:
          </p>
          <a href="mailto:security@kandryn.com" style={{ display: 'inline-block', marginTop: 8, fontSize: 22, fontWeight: 600, lineHeight: 1.25, color: '#ffffff' }}>
            security@kandryn.com
          </a>
          <p style={{ fontSize: 14, lineHeight: 1.6, marginTop: 10, color: 'var(--color-accent-200)' }}>
            We respond to security questions within 1 business day.
          </p>
          <p style={{ fontSize: 13, lineHeight: 1.6, marginTop: 14, color: 'var(--color-accent-200)', maxWidth: 720 }}>
            Found a vulnerability? Please disclose responsibly. We do not currently have a formal bug bounty programme,
            but we acknowledge and credit responsible disclosures.
          </p>
        </div>

        {/* Responsible disclosure */}
        <div style={{ marginTop: 24, borderLeft: '2px solid var(--color-divider)', padding: '16px 20px' }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--color-neutral-600)', marginBottom: 8 }}>
            Responsible disclosure
          </div>
          <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--color-neutral-800)', margin: 0, maxWidth: 760 }}>
            To report a security vulnerability, email{' '}
            <a href="mailto:security@kandryn.com" style={{ color: 'var(--color-accent)', fontWeight: 700 }}>
              security@kandryn.com
            </a>{' '}
            with details. Please do not disclose publicly until we have had 90 days to investigate and remediate.
          </p>
        </div>
      </section>
        </div>
      </div>
    </>
  );
}