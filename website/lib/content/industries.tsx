import type { ReactNode } from 'react';
import { CaseTimeline, PlanVersionPick, ReceiptCalc, RecordsTable, ReportQueues, ReviewClock } from '@/components/marketing/visuals';
import { CLAIMS_CLOCK, CLAIMS_RULE, countedDays, elapsedDays } from '@/lib/examples/claimsClock';
import { HHS_MILESTONES, waitFromAuthorization, waitFromReferral } from '@/lib/examples/hhsWait';
import { RETAIL_LINE, RETAIL_RULE, amountPaid, expectedRefund, money } from '@/lib/examples/retailRefund';
import { BANKING_APPLICATIONS, routeTo } from '@/lib/examples/bankingQueue';
import { PLAN_CLAIM, PLAN_VERSIONS, versionForServiceDate } from '@/lib/examples/planVersion';
import { AUTHOR_CORRECTION, PUBLIC_SAFETY_REPORTS, queueFor, SUPERVISORY_REVIEW } from '@/lib/examples/publicSafetyReports';

/**
 * The six industry pages, as content.
 *
 * One record per page against a shared template. Everything that makes a page
 * worth reading is here and individually editable, including the artifact,
 * which differs by industry because the shape of the misunderstanding differs
 * by industry.
 *
 * Every number rendered on these pages comes from `lib/examples/`, so a page
 * and the homepage cannot drift apart. Every scenario is invented. No carrier,
 * agency, retailer, bank or plan named here exists, and none of these rules is
 * an industry standard, a regulation, or advice. They are examples of the KIND
 * of rule that decides what software should do, and Kandryn ships none of
 * them: a customer's own documented rules are the only ones a run ever sees.
 */

export interface SourceRow {
  source: string;
  contributes: string;
}

export interface BoundaryCase {
  /** The situation the first implementation usually gets wrong. */
  situation: string;
  expected: string;
  /** True where the right answer is a business decision, not a code decision. */
  ownerQuestion?: boolean;
}

export interface Industry {
  slug: string;
  /** The menu column this page sits under, and the middle breadcrumb. */
  group: 'Government' | 'Retail & Financial Services' | 'Insurance';
  groupHref?: string;
  label: string;
  short: string;
  /** One line for the menu, the overview card and the homepage. */
  blurb: string;
  /** The decision the page turns on, in one line. */
  decision: string;

  h1: string;
  lead: string;
  audience: string;

  /** A. What the business team is trying to accomplish. */
  objective: string;
  costOfGettingItWrong: string;

  /** B. Where the meaning lives. */
  sources: SourceRow[];

  /** C. Why the ticket alone is not enough. */
  ticket: string;
  interpretations: [string, string];
  rule: string;
  humanDecision: string;

  /** D. How Kandryn helps on this request. */
  help: { label: string; body: string }[];

  /** E. What reviewers see. */
  exampleHeading: string;
  example: string;
  rows: [string, string][];
  result: string;
  convention: string;
  visual: ReactNode;
  businessReview: string;
  engineeringReview: string;

  /** F. Boundary cases. */
  boundaries: BoundaryCase[];

  /** G. Keeping context current. */
  current: { change: string; customer: string; kandryn: string };

  /** H. How to evaluate value. */
  pilot: { request: string; people: string; measures: string[] };

  relatedUseCase: { label: string; href: string };
  cta: string;
  metaTitle: string;
  metaDescription: string;
}

/* The two milestones that bound the program's measure are marked, so the
   timeline shows which of the four dates the rule actually reads. */
const HHS_BOUNDING = new Set(['Service authorized', 'First service delivered']);
const hhsEvents = HHS_MILESTONES.map((m) => ({
  date: new Date(m.date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
  label: m.label,
  counts: HHS_BOUNDING.has(m.label),
}));

export const INDUSTRIES: Industry[] = [
  // ──────────────────────────────────────────────────────────────────────
  {
    slug: 'government/health-human-services',
    group: 'Government',
    label: 'Health & Human Services (HHS)',
    short: 'Government HHS',
    blurb: 'Program measures, eligibility and service milestones.',
    decision: 'Which date starts a wait.',
    h1: 'Carry program rules into the systems that coordinate services.',
    lead: 'A referral, an eligibility decision, an authorization and a first service are different milestones. A request to report on waiting time only becomes implementable once the program defines which milestones count.',
    audience: 'Program director, service operations manager, business analyst, reporting engineer.',

    objective:
      'A program director needs a dependable view of how long participants wait for the service the program is accountable for. The number goes into performance reviews, capacity planning and, often, a report somebody outside the agency reads. What the director owns is not a query. It is a definition: the interval the program has committed to managing, from the event the program controls to the moment a participant is served.',
    costOfGettingItWrong:
      'A measure built on the wrong starting event is not visibly broken. It returns a number, the number looks plausible, and it is used. If it begins at referral rather than authorization, it absorbs the eligibility process, and a program that improved its scheduling can appear to have got worse because eligibility slowed down. The report then drives a decision about staffing or capacity that the data never supported.',

    sources: [
      { source: 'Program reporting guide', contributes: 'The definition: which event starts the interval, which ends it, and which cases belong in the population at all.' },
      { source: 'The work item and its acceptance criteria', contributes: 'The population and the shape of the output the director asked for.' },
      { source: 'Case event history', contributes: 'The dated milestones the calculation runs on, and the gaps where a milestone is missing.' },
      { source: 'The existing report implementation', contributes: 'How cases are already grouped and filtered, so a new measure does not contradict a published one.' },
    ],

    ticket: 'Show how long participants wait for their first service.',
    interpretations: [
      'Referral to first service, the whole journey as a participant experiences it.',
      'Authorization to first service, the part the service team schedules and controls.',
    ],
    rule: 'The fictional program measures the wait from service authorization to first service.',
    humanDecision:
      'The rule settles which events bound the interval. It does not settle what to do with a participant who was authorized and is still waiting, and it does not settle which episode counts when a case is authorized more than once. Those stay with the program owner, and the useful thing a proposal can do is surface them rather than quietly choose.',

    help: [
      { label: 'The work item it starts from', body: 'The request for a service-wait measure, with its acceptance criteria and the population it names.' },
      { label: 'The background it follows', body: 'The parent initiative above the ticket, and the passages of the program reporting guide that mention the measure.' },
      { label: 'The repository it reads', body: 'The files the change planner selects as relevant: the existing report, the case event model, and the tests around them. Field names shown on this page are illustrative.' },
      { label: 'What it proposes', body: 'A calculation over the milestone events, and acceptance examples written in dates rather than in code, so the program owner can check them.' },
      { label: 'What reviewers get back', body: 'The proposed change on its own branch, and the run record of which material informed it, as identifiers and counts.' },
    ],

    exampleHeading: 'When does the wait for service begin?',
    example:
      'A referral arrives May 1. Eligibility is confirmed May 4. Service is authorized May 6. The first service occurs May 10. Under the fictional program rule the measure begins at authorization.',
    rows: [
      ['Request', 'Show how long participants wait for their first service.'],
      ['Source', 'Program reporting guide (fictional), service measures section'],
      ['Operating rule', 'The measure begins at service authorization.'],
    ],
    result: `${waitFromAuthorization()} elapsed days from authorization. Measured from referral instead, the same case reads ${waitFromReferral()}.`,
    convention:
      'Whole days between two dates, so May 6 to May 10 is four days, not five. The program owner confirms the convention before the measure is published.',
    visual: <CaseTimeline caption="Four milestones on one case. Two of them bound the measure." events={hhsEvents} />,
    businessReview: 'Does this measure represent the population and the start event the program intended?',
    engineeringReview: 'Does the calculation use the authorization and first-service events, and how does it display an authorized case that is still waiting?',

    boundaries: [
      {
        situation: 'A case is authorized and the first service has not happened yet.',
        expected: 'There is no completed interval. Show the case as open, keep it out of the average, and count it separately so a growing backlog is visible rather than hidden by exclusion.',
      },
      {
        situation: 'A case has more than one authorization episode.',
        expected: 'Which authorization pairs with which service is a program decision, not a code decision. A proposal should ask rather than pick the earliest or the latest by default.',
        ownerQuestion: true,
      },
      {
        situation: 'A first service is recorded with no authorization on file.',
        expected: 'Exclude it from the measure and report the count of excluded cases, so a data-quality problem reads as a data-quality problem rather than as a shorter wait.',
      },
    ],

    current: {
      change: 'The program revises the measure for a later reporting period, moving the start event or narrowing the population.',
      customer: 'The program owner supplies the revised definition and the date it applies from. Kandryn does not learn that a definition changed, and it does not watch for policy updates.',
      kandryn:
        'The revised document is uploaded to the project and the repository index refreshes after the next Kandryn commit. The next run selects the current material and can propose a change that carries acceptance examples for both periods.',
    },

    pilot: {
      request: 'One measure, on one existing report, with a definition the program owner can point at in writing.',
      people: 'A program owner who can settle the definition, and a reporting engineer who knows the case event model.',
      measures: [
        'Time from the request landing to a proposal the program owner can read.',
        'How much back and forth it took to agree what the measure meant.',
        'Corrections the reviewers asked for before accepting the change.',
      ],
    },

    relatedUseCase: { label: 'Change an Operational Report', href: '/use-cases/change-an-operational-report' },
    cta: 'Discuss a program reporting rule.',
    metaTitle: 'Government Health & Human Services',
    metaDescription:
      'A service-wait measure depends on which milestone starts the clock. A fictional worked example showing how a program definition changes the implementation and the acceptance test.',
  },

  // ──────────────────────────────────────────────────────────────────────
  {
    slug: 'government/public-safety',
    group: 'Government',
    label: 'Public Safety',
    short: 'Public Safety',
    blurb: 'Records procedures and report approval queues.',
    decision: 'Who owns a returned report.',
    h1: 'Carry agency reporting procedures into records-system changes.',
    lead: 'Two reports can belong to the same incident and still require action from different people. Queue software needs the status of each report and the procedure governing the next handoff.',
    audience: 'Records supervisor, records administrator, application analyst, engineer.',

    objective:
      'A records supervisor needs to see the work that is actually theirs to action. A supervisory queue is a worklist, and a worklist is only useful if everything in it is waiting on the person reading it. The supervisor owns the procedure that says when a report becomes theirs and when it goes back to its author.',
    costOfGettingItWrong:
      'A queue that filters at the wrong level shows reports nobody can act on. The supervisor loses confidence in it within a week and goes back to asking people directly, which is the manual process the change was meant to replace. Worse, a report genuinely waiting for approval can sit unnoticed among items that are not actionable.',

    sources: [
      { source: 'Records procedure', contributes: 'When a report enters supervisory review, when it returns to its author, and who owns the next action in each state.' },
      { source: 'The work item and its acceptance criteria', contributes: 'Which queue is being built and what the supervisor expects to see in it.' },
      { source: 'Report state model', contributes: 'The statuses a report can hold and the transitions between them, including resubmission.' },
      { source: 'The existing queue implementation', contributes: 'Whether the current filter reads incident-level or report-level state.' },
    ],

    ticket: 'Show reports awaiting supervisory approval.',
    interpretations: [
      'Filter on the incident, so any incident with activity awaiting review appears.',
      'Filter on the report, so only the individual reports in supervisory review appear.',
    ],
    rule: 'Under the fictional agency procedure a submitted report enters the supervisor queue, and a report returned for correction stays with its author until resubmitted.',
    humanDecision:
      'The procedure settles ownership per report. It does not settle what happens when a report is reassigned while a correction is outstanding, which is a question about who the agency considers responsible rather than a question about software.',

    help: [
      { label: 'The work item it starts from', body: 'The request for a supervisory queue, with the acceptance criteria describing what should and should not appear.' },
      { label: 'The background it follows', body: 'The parent initiative, and the passages of the records procedure that describe submission, return and resubmission.' },
      { label: 'The repository it reads', body: 'The selected files behind the current queue and the report state model. Status names on this page are illustrative.' },
      { label: 'What it proposes', body: 'A filter that reads report-level state, and transition tests that cover the return and the resubmission rather than only the happy path.' },
      { label: 'What reviewers get back', body: 'The proposed change on its own branch, with the record of which procedure passages and files informed it.' },
    ],

    exampleHeading: 'Which reports are ready for supervisory review?',
    example:
      'Two reports belong to the same fictional incident. One has been submitted. The other was returned for correction and has not been resubmitted. The supervisor asks for a list of reports awaiting approval.',
    rows: [
      ['Request', 'Show reports awaiting supervisory approval.'],
      ['Source', 'Records procedure (fictional), report review section'],
      ['Operating rule', 'Submitted reports go to the supervisor. Returned reports stay with the author until resubmitted.'],
    ],
    result: 'One report in supervisory review. One in the author correction queue. The incident appears in both views, and in neither queue twice.',
    convention: 'State is held on the report, not on the incident. No personal data appears in this example.',
    visual: (
      <ReportQueues
        caption="One incident, two reports, two queues. The report the supervisor would expect to see is in the author's list, which is the point."
        queues={[SUPERVISORY_REVIEW, AUTHOR_CORRECTION].map((name) => ({
          name,
          owner: name === SUPERVISORY_REVIEW ? 'the records supervisor' : 'the reporting officer',
          primary: name === SUPERVISORY_REVIEW,
          items: PUBLIC_SAFETY_REPORTS.filter((r) => queueFor(r) === name).map((r) => ({
            reference: r.reference,
            state: r.stateLabel,
            next: r.nextAction,
          })),
        }))}
      />
    ),
    businessReview: 'Does each queue show only the work the person reading it can act on?',
    engineeringReview: 'Does the filter operate on the report rather than the incident, and does resubmission return the record to supervisory review?',

    boundaries: [
      {
        situation: 'A returned report is corrected and resubmitted.',
        expected: 'It leaves the author queue and re-enters supervisory review. This transition is the one most often missing from a first implementation, because the happy path never exercises it.',
      },
      {
        situation: 'A report has already been approved.',
        expected: 'It appears in neither queue. An approved report in a supervisory list is the same defect as a returned one, read from the other end.',
      },
      {
        situation: 'A report is reassigned to a different author while a correction is outstanding.',
        expected: 'Whether the correction follows the report or stays with the original author is an agency decision about responsibility. A proposal should raise it rather than encode an assumption.',
        ownerQuestion: true,
      },
    ],

    current: {
      change: 'The agency adds a state, for example a distinct correction-submitted step between the author and the supervisor.',
      customer: 'The records administrator updates the procedure text and the state model. Kandryn does not detect that an agency procedure changed.',
      kandryn:
        'With the updated procedure uploaded and the repository index refreshed, the next run selects the current state model and can propose the queue change with tests for the new transition.',
    },

    pilot: {
      request: 'One queue, with a procedure the records supervisor can point at and a small set of fictional reports.',
      people: 'A records supervisor who owns the procedure, and an application engineer who knows the state model.',
      measures: [
        'Incorrect inclusions and exclusions against an agreed set of test reports.',
        'Whether the proposal covered the resubmission transition without being asked.',
        'Corrections the reviewers requested before accepting the change.',
      ],
    },

    relatedUseCase: { label: 'Update a Workflow or Approval Queue', href: '/use-cases/update-a-workflow' },
    cta: 'Discuss a records workflow.',
    metaTitle: 'Public Safety',
    metaDescription:
      'A supervisory queue depends on report-level state, not incident-level state. A fictional worked example showing how an agency procedure changes the filter and the transition tests.',
  },

  // ──────────────────────────────────────────────────────────────────────
  {
    slug: 'retail',
    group: 'Retail & Financial Services',
    label: 'Retail',
    short: 'Retail',
    blurb: 'Promotions, returns and refund rules.',
    decision: 'How much is refunded.',
    h1: 'Turn retail policies into consistent software behavior.',
    lead: 'A promotion affects more than the original checkout. When a shopper returns one item from a bundle, the original discount allocation can determine the correct refund.',
    audience: 'Merchandising lead, returns operations lead, ecommerce product owner, engineer.',

    objective:
      'A returns operations lead needs one refund amount that every channel agrees on. The amount is not a calculation the team invents; it follows from the returns policy and from what the customer actually paid. What the lead owns is the policy, and the expectation that the store and the website apply it the same way on the same transaction.',
    costOfGettingItWrong:
      'A refund that uses the current catalog price instead of the amount paid is wrong in one direction during a promotion and wrong in the other after it ends. It is also quiet: the customer who is overpaid does not call, so the error surfaces as margin loss in a monthly report rather than as a bug. A difference between the store and the website is worse, because it reaches a customer who can see both.',

    sources: [
      { source: 'Returns policy', contributes: 'What the shopper is entitled to receive for a returned item.' },
      { source: 'Promotion terms', contributes: 'How a bundle discount is allocated across the items in it.' },
      { source: 'The original transaction line', contributes: 'The recorded price and allocated discount for the item being returned.' },
      { source: 'The work item and its acceptance criteria', contributes: 'Which channels the change has to cover and what the expected refund is.' },
    ],

    ticket: 'Support partial returns for promotional bundles.',
    interpretations: [
      "Refund the item's current price, which is simple and wrong whenever a price has moved.",
      'Refund the amount paid on the original transaction, after the discount allocated to that item.',
    ],
    rule: 'The fictional returns policy refunds the original item amount after its allocated promotion discount.',
    humanDecision:
      'The policy settles which amount. It does not settle how fractional cents are handled when a multi-quantity line is partially returned, and that rounding decision belongs to the retailer, because it is a question about money rather than about arithmetic.',

    help: [
      { label: 'The work item it starts from', body: 'The request to support partial bundle returns, with the acceptance criteria naming the channels.' },
      { label: 'The background it follows', body: 'The parent initiative, and the passages of the returns policy and promotion terms that bear on allocation.' },
      { label: 'The repository it reads', body: 'The selected files behind the refund path and the transaction model. Field names on this page are illustrative.' },
      { label: 'What it proposes', body: 'A calculation that reads the recorded allocation rather than recomputing a discount, and an acceptance example stated in money.' },
      { label: 'What reviewers get back', body: 'The proposed change on its own branch, and the record of which policy passages and files informed it.' },
    ],

    exampleHeading: 'How much should the customer receive for one returned bundle item?',
    example: `A retailer sells an item with a ${money(RETAIL_LINE.originalPrice)} original price as part of a promotional bundle. The transaction allocates ${money(RETAIL_LINE.allocatedDiscount)} of the bundle discount to that item. The fictional returns policy refunds the amount originally paid for the returned item.`,
    rows: [
      ['Request', 'Support partial returns for promotional bundles.'],
      ['Source', 'Returns policy (fictional), promotional returns section'],
      ['Operating rule', RETAIL_RULE],
    ],
    result: `${money(RETAIL_LINE.originalPrice)} original price minus ${money(RETAIL_LINE.allocatedDiscount)} allocated discount is a ${money(expectedRefund())} refund.`,
    convention: 'Tax and tender are out of scope for this example. A real change would state how both are handled.',
    visual: (
      <ReceiptCalc
        caption="One line from the original transaction. The allocation is recorded, not recomputed."
        lines={[
          { label: 'Original price', value: money(RETAIL_LINE.originalPrice) },
          { label: 'Allocated bundle discount', value: `minus ${money(RETAIL_LINE.allocatedDiscount)}` },
          { label: 'Amount paid', value: money(amountPaid()) },
        ]}
        total={{ label: 'Expected refund', value: money(expectedRefund()) }}
      />
    ),
    businessReview: "Does the refund match the retailer's treatment of partial promotional returns?",
    engineeringReview: 'Does the implementation use the recorded transaction allocation, and does the acceptance example hold across the supported return channels?',

    boundaries: [
      {
        situation: 'The catalog price changes after the original sale.',
        expected: 'The refund does not move. This is the case that separates an implementation reading the transaction from one reading the catalog, and it is worth writing as a test even though nothing in the ticket mentions it.',
      },
      {
        situation: 'The same item is returned twice.',
        expected: 'The second return refunds nothing. A refund path that recalculates from the original line without checking what has already been returned will pay out again.',
      },
      {
        situation: 'A multi-quantity line is partially returned and the allocation does not divide evenly.',
        expected: 'The rounding rule is the retailer’s decision. A proposal should surface the fractional-cent question rather than silently round one way.',
        ownerQuestion: true,
      },
    ],

    current: {
      change: 'A new allocation method is introduced for future promotions.',
      customer: 'Merchandising defines the new method and the date it applies from, and decides that historical transactions keep the allocation recorded against them.',
      kandryn:
        'The updated promotion terms are uploaded and the repository index refreshes after the next Kandryn commit, so a later run proposes against the current rule rather than the old one. Kandryn does not notice a promotion changing on its own.',
    },

    pilot: {
      request: 'One promotion type and one partial-return scenario, across two channels the team already supports.',
      people: 'A returns operations lead who owns the policy, and an engineer who knows the transaction model.',
      measures: [
        'Whether the store and digital paths produce the same amount on the same transaction.',
        'Effort spent clarifying the policy before anyone could judge a proposal.',
        'Corrections requested before the change was accepted.',
      ],
    },

    relatedUseCase: { label: 'Review a Change Against Requirements', href: '/use-cases/review-against-requirements' },
    cta: 'Discuss a retail operating rule.',
    metaTitle: 'Retail',
    metaDescription:
      'A partial return from a promotional bundle depends on the recorded discount allocation. A fictional worked example showing how a returns policy changes the calculation and the test.',
  },

  // ──────────────────────────────────────────────────────────────────────
  {
    slug: 'banking-financial-services',
    group: 'Retail & Financial Services',
    label: 'Banking & Financial Services',
    short: 'Banking & Financial Services',
    blurb: 'Approval policies, exceptions and workflow routing.',
    decision: 'Where an exception goes.',
    h1: 'Bring approval policies and exception rules into financial workflows.',
    lead: 'Pending is a status, not a complete routing decision. An application with a documented exception and one waiting for documents can require different teams to act.',
    audience: 'Lending operations leader, workflow owner, business analyst, engineer.',

    objective:
      'A lending operations leader needs each application to reach the team that can move it forward. The queue is the mechanism, but the thing being encoded is the approval policy: which situations need a second approver, and which need somebody to chase a document. This page is about workflow routing. It is not about credit decisions.',
    costOfGettingItWrong:
      'Routing on status alone puts two very different cases in one pile. An application needing a second approver waits behind one that needs a phone call to the applicant, and the second approver, seeing a queue full of items they cannot action, stops treating it as their queue. The delay lands on the applicant, and nothing in the system records why.',

    sources: [
      { source: 'Exception procedure', contributes: 'Which documented exceptions require a second approver, and which categories qualify.' },
      { source: 'The work item and its acceptance criteria', contributes: 'The queue being added and what belongs in it.' },
      { source: 'Workflow state model', contributes: 'The statuses an application holds and the reason recorded alongside each one.' },
      { source: 'Queue ownership rules', contributes: 'Which team owns which queue, so a routing change does not move work to a team that cannot act on it.' },
    ],

    ticket: 'Add a queue for applications requiring second approval.',
    interpretations: [
      'Route on the pending status, which gathers every application that is not progressing.',
      'Route on the reason for the pending status, which separates an exception from a missing document.',
    ],
    rule: 'Under the fictional bank policy a qualifying documented exception goes to second approval, and an application awaiting income documentation goes to document follow-up.',
    humanDecision:
      'The policy settles the two clean cases. It does not settle an application that has both a documented exception and a missing document, and the precedence between them is an operations decision. Asking before encoding it is cheaper than discovering the answer from a complaint.',

    help: [
      { label: 'The work item it starts from', body: 'The request for a second-approval queue, with acceptance criteria naming what qualifies.' },
      { label: 'The background it follows', body: 'The parent initiative, and the passages of the exception procedure that define the qualifying categories.' },
      { label: 'The repository it reads', body: 'The selected files behind the current routing and the workflow state model. Category names on this page are illustrative.' },
      { label: 'What it proposes', body: 'A routing condition that reads both the exception category and the workflow state, with a decision table the operations lead can check line by line.' },
      { label: 'What reviewers get back', body: 'The proposed change on its own branch, and the record of which procedure passages and files informed it.' },
    ],

    exampleHeading: 'Which applications need a second approval?',
    example:
      'Two applications are pending. One carries a documented policy exception in a qualifying category. The other is waiting for income documentation. Only the first belongs in the second-approval queue.',
    rows: [
      ['Request', 'Add a queue for applications requiring second approval.'],
      ['Source', 'Exception procedure (fictional), qualifying categories section'],
      ['Operating rule', 'Qualifying documented exceptions go to second approval. Missing documents go to follow-up.'],
    ],
    result: 'Two applications, one status, two destinations. The reason is what routes them.',
    convention: 'Workflow routing only. Nothing on this page describes a credit decision.',
    visual: (
      <RecordsTable
        caption="Same high-level status. Different reason, different queue."
        columns={['Application', 'Status', 'Reason pending', 'Next destination']}
        rows={BANKING_APPLICATIONS.map((a) => ({
          cells: [a.reference, a.status, a.reasonLabel, routeTo(a)],
          highlight: a.reason === 'documented-exception',
        }))}
      />
    ),
    businessReview: 'Does each application reach the team that can take the next action?',
    engineeringReview: 'Does the routing condition check both the exception category and the workflow state, rather than status alone?',

    boundaries: [
      {
        situation: 'The exception is resolved.',
        expected: 'The application leaves the second-approval queue. A routing rule written only as an entry condition will leave it there.',
      },
      {
        situation: 'An exception is in a category the procedure does not list.',
        expected: 'It does not qualify, and the application should not silently fall into the default queue as though the category had been checked. Count these and show them.',
      },
      {
        situation: 'An application has both a documented exception and a missing document.',
        expected: 'Which rule wins is an operations decision. A proposal should put the question in front of the owner, with the two candidate behaviors spelled out, rather than resolve it by the order of two conditions.',
        ownerQuestion: true,
      },
    ],

    current: {
      change: 'An exception category is retired and a new one replaces it.',
      customer: 'Operations defines the change, decides how open applications in the retired category are treated, and updates the procedure.',
      kandryn:
        'The revised procedure is uploaded and the repository index refreshes after the next Kandryn commit. The next run selects the current categories. Kandryn does not discover a policy change by itself.',
    },

    pilot: {
      request: 'One routing rule, on fictional applications, with the exception procedure in writing.',
      people: 'A workflow owner who can settle precedence, and an engineer who knows the state model.',
      measures: [
        'Routing accuracy against an agreed set of fictional applications.',
        'Clarification effort before the rule was implementable.',
        'Whether the unresolved precedence question was raised rather than assumed.',
      ],
    },

    relatedUseCase: { label: 'Implement a Business Rule', href: '/use-cases/implement-a-business-rule' },
    cta: 'Discuss a financial workflow exception.',
    metaTitle: 'Banking & Financial Services',
    metaDescription:
      'Two applications can share a pending status and need different teams. A fictional worked example showing how an exception procedure changes the routing condition and the decision table.',
  },

  // ──────────────────────────────────────────────────────────────────────
  {
    slug: 'property-casualty-insurance',
    group: 'Insurance',
    label: 'Property & Casualty (P&C) Insurance',
    short: 'Property & Casualty Insurance',
    blurb: 'Claims states, review clocks and operations reporting.',
    decision: 'When a claim clock pauses.',
    h1: 'Make claims software reflect how your organization measures a claim.',
    lead: 'A claim can remain open while active review is paused. A useful operations report depends on the difference between elapsed time and time in the review states the carrier counts.',
    audience: 'Claims operations leader, claims system owner, reporting analyst, engineer.',

    objective:
      'A claims operations leader needs to know how long claims actually spend under review, because that is the part the claims team controls. Elapsed time includes waiting on other people. The measure that drives staffing and service commitments is the time the organization is accountable for, and the definition of that time belongs to the carrier.',
    costOfGettingItWrong:
      'A report that counts elapsed days makes a team look slow for waiting on a document it already chased. Decisions follow: more staff on a queue that is not the bottleneck, or a service commitment set against a number nobody can influence. The report is used for months before anyone questions the definition, because it is not wrong in an obvious way.',

    sources: [
      { source: 'Claims operating guide', contributes: 'Which states count as review, and the rule that pauses the clock.' },
      { source: 'The work item and its acceptance criteria', contributes: 'The report being changed and the value the operations lead expects on a known claim.' },
      { source: 'Claim status history', contributes: 'The transitions the calculation accumulates over.' },
      { source: 'The existing report implementation', contributes: 'What the report currently counts, so the change is a correction rather than a second definition.' },
    ],

    ticket: 'Add review days to the claims operations report.',
    interpretations: [
      'Total days open, which is one subtraction and needs no state history.',
      'Accumulated days in qualifying review states, which needs the transitions.',
    ],
    rule: CLAIMS_RULE,
    humanDecision:
      'The rule settles what to exclude. It does not settle whether a reopened claim continues its original clock or starts a new episode, and that is a business question about what the carrier is measuring rather than a question about code.',

    help: [
      { label: 'The work item it starts from', body: 'The request to add review days, with the acceptance criteria and the expected value.' },
      { label: 'The background it follows', body: 'The parent initiative, and the passages of the claims operating guide describing the pause.' },
      { label: 'The repository it reads', body: 'The selected files behind the report and the status history model. State names on this page are illustrative.' },
      { label: 'What it proposes', body: 'An interval calculation over the review states, and an acceptance example that an implementation subtracting two dates would fail.' },
      { label: 'What reviewers get back', body: 'The proposed change on its own branch, and the record of which guide passages and files informed it.' },
    ],

    exampleHeading: `${countedDays()} review days across ${elapsedDays()} elapsed days.`,
    example: `A claim spends ${CLAIMS_CLOCK[0].days} days in review, ${CLAIMS_CLOCK[1].days} days waiting for documents, and ${CLAIMS_CLOCK[2].days} more day in review. The fictional carrier pauses the review clock while requested documents are outstanding. This is the same example the homepage uses, from the same fixture.`,
    rows: [
      ['Request', 'Add review days to the claims operations report.'],
      ['Source', 'Claims Operating Guide (fictional), section 4.2'],
      ['Operating rule', CLAIMS_RULE],
    ],
    result: `${countedDays()} review days across ${elapsedDays()} elapsed days.`,
    convention:
      'Each interval is a whole number of elapsed days and the intervals are contiguous, so elapsed is their sum. A real change would state how part days are handled.',
    visual: (
      <ReviewClock
        caption="Two review intervals with a pause between them. Only the review intervals accumulate."
        segments={CLAIMS_CLOCK}
      />
    ),
    businessReview: "Does the report reflect the carrier's treatment of waiting periods?",
    engineeringReview: 'Does the calculation accumulate both review intervals, and does it resume correctly after the documents arrive?',

    boundaries: [
      {
        situation: 'A claim waits for documents more than once.',
        expected: 'Every waiting interval is excluded, not just the first. An implementation that handles one pause often fails the second, and the acceptance example should contain two.',
      },
      {
        situation: 'A claim is still in review when the report runs.',
        expected: 'Count the time accumulated so far and mark the interval open, so an active claim is not reported as though it had finished.',
      },
      {
        situation: 'A closed claim is reopened.',
        expected: 'Whether the clock continues or a second episode begins is a carrier decision. A proposal should raise it, because either answer is defensible and they give different numbers.',
        ownerQuestion: true,
      },
    ],

    current: {
      change: 'The carrier adds a state, for example awaiting a specialist response, that sits between review and waiting.',
      customer: 'Claims operations decides whether the new state counts as review before any report changes, and updates the operating guide.',
      kandryn:
        'The updated guide is uploaded and the repository index refreshes after the next Kandryn commit, so a later run proposes against the current state map. Kandryn does not decide whether a new state counts.',
    },

    pilot: {
      request: 'One claims report, one agreed state map, and a small set of test histories including a double pause.',
      people: 'A claims operations leader who owns the definition, and an engineer who knows the status history.',
      measures: [
        'Time from the request to a proposal the operations lead can read.',
        'Whether the proposal handled the second waiting interval without being told.',
        'Corrections requested before the change was accepted.',
      ],
    },

    relatedUseCase: { label: 'Change an Operational Report', href: '/use-cases/change-an-operational-report' },
    cta: 'Discuss a claims reporting change.',
    metaTitle: 'Property & Casualty Insurance',
    metaDescription:
      'Review days and elapsed days are not the same measure. A fictional worked example showing how a carrier rule that pauses the clock changes the calculation and the acceptance test.',
  },

  // ──────────────────────────────────────────────────────────────────────
  {
    slug: 'health-insurance',
    group: 'Insurance',
    label: 'Health Insurance',
    short: 'Health Insurance',
    blurb: 'Plan versions, effective dates and claim review.',
    decision: 'Which plan version applies.',
    h1: 'Connect plan rules and effective dates to health insurance software changes.',
    lead: 'A claims reviewer may see several plan versions, a service date and a later receipt date. The source rule determines which version belongs on the review screen.',
    audience: 'Benefits operations lead, claims configuration analyst, product owner, engineer.',

    objective:
      'A benefits operations lead needs the review screen to show the configuration that actually governs the claim in front of the reviewer. A reviewer comparing a claim against the wrong plan version reaches a defensible conclusion from the wrong facts, and the screen gives them no reason to doubt it. This page is about what is displayed for review. It is not about coverage decisions.',
    costOfGettingItWrong:
      'Around a plan year boundary the receipt date and the service date point at different versions. A screen that quietly uses whichever is easier to reach will be right most of the year and wrong for the claims that arrive in January, which is also when volume is highest. The error is invisible to the reviewer, because the screen shows one version and does not say why.',

    sources: [
      { source: 'Plan effective-date rule', contributes: 'Which date selects the configuration that governs a claim.' },
      { source: 'Plan version definitions', contributes: 'The versions and the date ranges they are effective for.' },
      { source: 'The claim record', contributes: 'The service date and the receipt date, which are different fields and often different years.' },
      { source: 'The work item and its acceptance criteria', contributes: 'The review screen being changed and what the reviewer should see.' },
    ],

    ticket: 'Display the applicable benefit configuration on the claim review screen.',
    interpretations: [
      'The version effective when the claim was received, which is the version a current lookup returns.',
      'The version effective on the date of service, which is the version the care was given under.',
    ],
    rule: 'Under the fictional plan the service date selects the effective configuration.',
    humanDecision:
      'The rule settles the ordinary case. It does not settle a claim with no service date recorded, and it does not settle a multi-line claim whose lines fall on either side of a version boundary. Both are plan-owner questions, and the second one is the kind that is cheaper to ask than to discover.',

    help: [
      { label: 'The work item it starts from', body: 'The request to display the applicable configuration, with the acceptance criteria.' },
      { label: 'The background it follows', body: 'The parent initiative, and the passages of the plan documentation describing the effective-date rule.' },
      { label: 'The repository it reads', body: 'The selected files behind the review screen and the version lookup. Field names on this page are illustrative.' },
      { label: 'What it proposes', body: 'A lookup keyed on the service date, and a year-boundary acceptance example that a receipt-date implementation would fail.' },
      { label: 'What reviewers get back', body: 'The proposed change on its own branch, and the record of which passages and files informed it.' },
    ],

    exampleHeading: 'Which plan version applies to this claim?',
    example:
      'A service occurs on December 29. The claim arrives on January 4, after the plan version changed on January 1. In the fictional plan the service date determines the configuration shown on the review screen.',
    rows: [
      ['Request', 'Display the applicable benefit configuration on the claim review screen.'],
      ['Source', 'Plan documentation (fictional), effective dates section'],
      ['Operating rule', 'The service date selects the effective configuration.'],
    ],
    result: `Display the ${versionForServiceDate(PLAN_CLAIM.serviceDate).label}. A lookup using the receipt date would show the ${versionForServiceDate(PLAN_CLAIM.receiptDate).label}.`,
    convention: 'A version is effective from its start date inclusive. Configuration display only, not a coverage decision.',
    visual: (
      <PlanVersionPick
        caption="Two dates on one claim. Only one of them selects the version."
        dates={[
          { label: 'Date of service', value: 'December 29', drives: true },
          { label: 'Date received', value: 'January 4' },
        ]}
        versions={PLAN_VERSIONS.map((v) => ({
          label: v.label,
          range: v.effectiveFrom === '2026-01-01' ? 'Effective through December 31' : 'Effective from January 1',
          selected: v.label === versionForServiceDate(PLAN_CLAIM.serviceDate).label,
        }))}
      />
    ),
    businessReview: 'Does the displayed configuration follow the documented plan rule?',
    engineeringReview: 'Does the implementation use the service date for the lookup, and does it cover a claim received after the plan year changed?',

    boundaries: [
      {
        situation: 'The service falls on January 1, the first day of the new version.',
        expected: 'The new version applies, because a version is effective from its start date inclusive. This is the off-by-one the boundary exists to catch.',
      },
      {
        situation: 'The claim has no service date recorded.',
        expected: 'There is no defensible default. Handling belongs to the plan owner, and the screen should say it cannot determine the version rather than show one.',
        ownerQuestion: true,
      },
      {
        situation: 'A multi-line claim has service dates on both sides of the boundary.',
        expected: 'Whether the screen resolves a version per line or refuses to show one for the claim as a whole is a plan-owner question, and it changes the shape of the screen rather than just the lookup.',
        ownerQuestion: true,
      },
    ],

    current: {
      change: 'A configuration correction is applied retroactively to a period that has already been reviewed.',
      customer: 'Business owners define what the correction applies to and from when. A repository change alone cannot set plan policy.',
      kandryn:
        'The updated plan documentation is uploaded and the repository index refreshes after the next Kandryn commit, so a later run proposes against the current rule. Kandryn does not detect a plan change.',
    },

    pilot: {
      request: 'One field on one review screen, with fictional claims that cross a version boundary.',
      people: 'A benefits operations lead who owns the rule, and an engineer who knows the version lookup.',
      measures: [
        'Whether the year-boundary case was covered without being asked for.',
        'Clarification effort before the rule was implementable.',
        'Corrections requested before the change was accepted.',
      ],
    },

    relatedUseCase: { label: 'Implement a Business Rule', href: '/use-cases/implement-a-business-rule' },
    cta: 'Discuss a plan effective-date scenario.',
    metaTitle: 'Health Insurance',
    metaDescription:
      'A claim received in January may be governed by December’s plan version. A fictional worked example showing how an effective-date rule changes the lookup and the acceptance test.',
  },
];

export function industryBySlug(slug: string): Industry | undefined {
  return INDUSTRIES.find((i) => i.slug === slug);
}
