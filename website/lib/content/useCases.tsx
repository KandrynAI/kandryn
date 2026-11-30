import type { ReactNode } from 'react';
import { MetricWorksheet, RecordsTable, ReviewComment } from '@/components/marketing/visuals';
import { countedDays, elapsedDays } from '@/lib/examples/claimsClock';
import { waitFromAuthorization, waitFromReferral } from '@/lib/examples/hhsWait';
import { RETAIL_LINE, expectedRefund, money } from '@/lib/examples/retailRefund';
import {
  BANKING_APPLICATIONS,
  DOCUMENT_FOLLOW_UP,
  routeTo,
  SECOND_APPROVAL,
} from '@/lib/examples/bankingQueue';
import {
  AUTHOR_CORRECTION,
  PUBLIC_SAFETY_REPORTS,
  SUPERVISORY_REVIEW,
} from '@/lib/examples/publicSafetyReports';

/**
 * The four use-case pages.
 *
 * An industry page asks "what does this mean where I work". A use-case page
 * asks "what work can I evaluate", so it is organized around the task rather
 * than the domain: when to reach for it, what to have ready, a worked example
 * borrowed from the industry that illustrates it best, the one way it usually
 * goes wrong, and a checklist a reviewer can hold against the result.
 *
 * Each page carries a different artifact because each task has a different
 * shape: a decision table for a rule, a worksheet for a measure, a transition
 * table for a workflow, and an actual review comment for a review.
 */

export interface UseCase {
  slug: string;
  label: string;
  h1: string;
  lead: string;
  body: string;

  /** When to reach for this one. */
  whenToUse: string[];
  /** What the team needs in hand before the run. */
  bring: string[];

  example: {
    heading: string;
    body: string;
    result: string;
    /** The counting or scope convention the example depends on. */
    convention: string;
  };
  artifact: ReactNode;
  /** A note under the artifact, where it needs one. */
  artifactNote?: string;

  output: string[];
  /** The way this task usually goes wrong, named. */
  failureMode: { title: string; body: string };
  /** What a reviewer checks before accepting. */
  checklist: string[];
  pilotMeasure: string;

  /** At least two, per the brief. */
  related: { label: string; href: string }[];
  metaTitle: string;
  metaDescription: string;
}

export const USE_CASES: UseCase[] = [
  // ──────────────────────────────────────────────────────────────────────
  {
    slug: 'implement-a-business-rule',
    label: 'Implement a Business Rule',
    h1: 'Turn a documented business rule into a reviewable software change.',
    lead: 'Choose the rule, its source, and one example that makes the correct outcome clear.',
    body: 'A lending team asks for second approval on a defined class of exceptions. The procedure identifies which cases qualify. Kandryn brings that rule together with the work item and repository context to prepare the change. Operations checks the routing decision. Engineering checks the implementation.',

    whenToUse: [
      'The behavior you want is already written down somewhere, in a procedure, a policy or a standard.',
      'Two people on the team would describe the correct outcome differently if asked separately.',
      'The change is small enough that one example settles whether it is right.',
    ],
    bring: [
      'The rule, and the document it lives in.',
      'The categories or conditions the rule turns on, named the way the business names them.',
      'One case that qualifies and one that does not, with the outcome you expect for each.',
      'The person who owns the rule, because at least one edge will need them.',
    ],

    example: {
      heading: 'Which applications need a second approval?',
      body: 'Two applications are pending. One carries a documented policy exception in a qualifying category. The other is waiting for income documentation. A decision table makes the rule checkable line by line, including the line nobody has decided yet.',
      result: `A qualifying exception enters ${SECOND_APPROVAL.toLowerCase()}. A missing document enters ${DOCUMENT_FOLLOW_UP.toLowerCase()}.`,
      convention: 'Workflow routing only. Nothing here describes a credit decision.',
    },
    artifact: (
      <RecordsTable
        caption="Four conditions, three answers and one open question. The open row is the useful part."
        columns={['Condition', 'Qualifying category', 'Documents complete', 'Destination']}
        rows={[
          {
            cells: [
              BANKING_APPLICATIONS[0].reasonLabel,
              'Yes',
              'Yes',
              routeTo(BANKING_APPLICATIONS[0]),
            ],
            highlight: true,
          },
          { cells: [BANKING_APPLICATIONS[1].reasonLabel, 'No', 'No', routeTo(BANKING_APPLICATIONS[1])] },
          { cells: ['Exception resolved', 'No longer applies', 'Yes', 'Leaves second approval'] },
          { cells: ['Exception and missing documents together', 'Yes', 'No', 'Needs a decision'] },
        ]}
      />
    ),
    artifactNote:
      'The last row is not an oversight. The procedure does not say which rule wins when both apply, and a proposal that picked one by the order of two conditions would be making an operations decision in code. Writing the row and leaving it open is what gets it answered.',

    output: [
      'A proposed change on its own branch, opened as a pull request.',
      'A decision table the rule owner can read without opening an editor.',
      'Acceptance examples for the qualifying case and the non-qualifying case.',
      'The references the run recorded, so a reviewer can see what informed it.',
    ],
    failureMode: {
      title: 'The rule is encoded as an entry condition and never as an exit.',
      body: 'A routing change that says how work arrives in a queue, and not how it leaves, looks correct on the day it ships. Items accumulate in the queue after the condition that put them there has been resolved, and the first person to notice is whoever has to work through it. Any rule that routes needs its reverse written as a test at the same time.',
    },
    checklist: [
      'A qualifying case reaches the queue the procedure names.',
      'A non-qualifying case does not.',
      'A resolved condition removes the item from the queue.',
      'A condition the procedure does not list is counted and shown, not silently defaulted.',
      'The unresolved combination is recorded as a question, not answered in code.',
    ],
    pilotMeasure:
      'Routing accuracy against an agreed set of fictional cases, and how many rounds of clarification it took before the rule was implementable.',

    related: [
      { label: 'Banking & Financial Services', href: '/industries/banking-financial-services' },
      { label: 'Health Insurance', href: '/industries/health-insurance' },
      { label: 'How business and domain context is built', href: '/platform/business-domain-context' },
    ],
    metaTitle: 'Implement a Business Rule',
    metaDescription:
      'Turn a documented rule into a change your team can review, with a decision table that covers the qualifying case, the exit condition and the combination nobody has decided yet.',
  },

  // ──────────────────────────────────────────────────────────────────────
  {
    slug: 'change-an-operational-report',
    label: 'Change an Operational Report',
    h1: 'Build reports around the measure your team actually uses.',
    lead: 'The definition of a measure determines the dates, statuses and records that belong in it.',
    body: 'A program manager requests a service-wait report. The program guide identifies authorization as the starting event. A dated example gives both reviewers a concrete way to check the proposed calculation, and the worksheet below is what it takes to get there before anyone writes a query.',

    whenToUse: [
      'Somebody has asked for a number, and the request names the number rather than its definition.',
      'The same measure already exists somewhere and the two versions do not agree.',
      'The answer changes depending on which date or status you start from.',
    ],
    bring: [
      'The definition, in writing, from whoever owns the measure.',
      'One worked case with the answer you expect, in dates rather than in prose.',
      'The population: which records belong in the measure and which never did.',
      'What to do with records that are incomplete, because there will be some.',
    ],

    example: {
      heading: 'The same case, two defensible definitions',
      body: `A referral arrives May 1, service is authorized May 6, and the first service occurs May 10. Measured from authorization the wait is ${waitFromAuthorization()} days. Measured from referral it is ${waitFromReferral()}. Neither is wrong in general. Only one is the measure the program owns. A claims report has the same shape: ${countedDays()} review days sit inside ${elapsedDays()} elapsed days once the carrier's pause rule is applied.`,
      result: `${waitFromAuthorization()} days from authorization, ${waitFromReferral()} from referral. The definition picks one.`,
      convention: 'Whole days between two dates. The owner confirms the convention before the measure is published.',
    },
    artifact: (
      <MetricWorksheet
        caption="Agree these six before anyone writes a query. Print it and fill it in with the owner."
        rows={[
          { field: 'Population', prompt: 'Which records belong in the measure, and which never did?' },
          { field: 'Start event', prompt: 'Which event starts the interval, and who controls it?' },
          { field: 'End event', prompt: 'Which event ends it, and what if it has not happened?' },
          { field: 'Exclusions', prompt: 'Which intervals or records are deliberately left out?' },
          { field: 'Incomplete records', prompt: 'What happens to a record missing one of those events?' },
          { field: 'Units and owner', prompt: 'Days, hours or business days, and who settles disputes?' },
        ]}
      />
    ),
    artifactNote:
      'Six rows, because a measure with any one of them unanswered will be implemented twice. The units row catches more disagreements than it looks like it should.',

    output: [
      'A proposed calculation on its own branch, opened as a pull request.',
      'Acceptance examples written in dates, so the owner can check them without reading code.',
      'A visible count of records excluded for incompleteness, rather than a silently smaller population.',
      'The references the run recorded, so a reviewer can see which definition informed it.',
    ],
    failureMode: {
      title: 'The measure is implemented as a subtraction.',
      body: 'Subtracting two dates is the implementation everyone reaches for, and it is right exactly when nothing interrupts the interval. One pause, one exclusion or one incomplete record and it is quietly wrong, in a way that still returns a plausible number. The acceptance example has to contain an interruption, or it does not test anything.',
    },
    checklist: [
      'The worked case returns the number the owner expects.',
      'A record with an interruption is handled, and the example contains one.',
      'An incomplete record is excluded and counted, not dropped.',
      'The units match what the owner said, including whether weekends count.',
      'The new measure does not contradict a published one without saying so.',
    ],
    pilotMeasure:
      'Time from the request to a proposal the owner can read, and how much of that time went on agreeing the definition rather than the implementation.',

    related: [
      { label: 'Government Health & Human Services', href: '/industries/government/health-human-services' },
      { label: 'Property & Casualty Insurance', href: '/industries/property-casualty-insurance' },
      { label: 'Lesson 1: choose your first business change', href: '/university/choose-your-first-business-change' },
    ],
    metaTitle: 'Change an Operational Report',
    metaDescription:
      'A measure is a definition before it is a query. A worked example and a printable worksheet covering population, start and end events, exclusions, incomplete records and units.',
  },

  // ──────────────────────────────────────────────────────────────────────
  {
    slug: 'update-a-workflow',
    label: 'Update a Workflow or Approval Queue',
    h1: 'Route work according to the procedure your team follows.',
    lead: 'The reason for a status change often determines whose turn it is.',
    body: 'A report returned for correction belongs with its author until resubmission. The change has to preserve both handoffs. Reviewing one returned report and one submitted report makes an incorrect queue filter visible immediately, which is why the transition table below is worth writing before the code.',

    whenToUse: [
      'A queue shows work the person reading it cannot act on.',
      'One record moves between people, and the handoff is written down in a procedure.',
      'The status alone does not say whose turn it is.',
    ],
    bring: [
      'The procedure that names the handoffs.',
      'The states a record can hold, and the events that move it between them.',
      'Who owns the next action in each state, by role rather than by name.',
      'Two records in different states that a correct queue would separate.',
    ],

    example: {
      heading: 'One incident, two reports, two owners',
      body: `Two reports belong to the same fictional incident. One is submitted and sits with the supervisor. The other was returned for correction and sits with its author. A filter that reads incident-level state puts both in the supervisor's queue, and the supervisor stops trusting the queue.`,
      result: `${PUBLIC_SAFETY_REPORTS[0].reference} in ${SUPERVISORY_REVIEW.toLowerCase()}. ${PUBLIC_SAFETY_REPORTS[1].reference} in the ${AUTHOR_CORRECTION.toLowerCase()}.`,
      convention: 'State is held on the report, not on the incident. No personal data appears in this example.',
    },
    artifact: (
      <RecordsTable
        caption="Every transition, with the role that owns the next action and where the record becomes visible."
        columns={['Current state', 'Event', 'Next state', 'Responsible role', 'Queue visibility']}
        rows={[
          { cells: ['Draft', 'Author submits', 'Submitted', 'Supervisor', SUPERVISORY_REVIEW], highlight: true },
          { cells: ['Submitted', 'Supervisor returns', 'Returned for correction', 'Author', AUTHOR_CORRECTION] },
          { cells: ['Returned for correction', 'Author resubmits', 'Submitted', 'Supervisor', SUPERVISORY_REVIEW], highlight: true },
          { cells: ['Submitted', 'Supervisor approves', 'Approved', 'Nobody', 'Neither queue'] },
        ]}
      />
    ),
    artifactNote:
      'The third row is the one a first implementation usually misses, because the happy path never exercises it. A queue change that cannot show a resubmitted report is not finished.',

    output: [
      'A proposed filter on its own branch, reading state at the level the procedure describes.',
      'Transition tests covering the return and the resubmission, not only the submission.',
      'The transition table, which outlives the change and is the thing the next person reads.',
      'The references the run recorded, so a reviewer can see which procedure passages informed it.',
    ],
    failureMode: {
      title: 'The filter reads the parent record instead of the child.',
      body: 'An incident, a case or an order is the thing people talk about, so it is the thing a filter tends to be written against. The individual report, task or line is where ownership actually lives. The two agree until one child moves and the other does not, which is precisely the situation a queue exists to handle.',
    },
    checklist: [
      'A submitted record appears in the approver queue.',
      'A returned record appears in its author queue and nowhere else.',
      'Resubmission moves the record back, and there is a test that proves it.',
      'An approved record appears in neither queue.',
      'Every state in the table has exactly one responsible role.',
    ],
    pilotMeasure:
      'Incorrect inclusions and exclusions against an agreed set of fictional records, and whether the resubmission transition was covered without being asked for.',

    related: [
      { label: 'Public Safety', href: '/industries/government/public-safety' },
      { label: 'Banking & Financial Services', href: '/industries/banking-financial-services' },
      { label: 'How review and governance works', href: '/platform/review-governance' },
    ],
    metaTitle: 'Update a Workflow or Approval Queue',
    metaDescription:
      'A queue is only useful if everything in it is waiting on the person reading it. A worked example and a full transition table with states, events, roles and queue visibility.',
  },

  // ──────────────────────────────────────────────────────────────────────
  {
    slug: 'review-against-requirements',
    label: 'Review a Change Against Requirements',
    h1: 'Give business and engineering reviewers the same acceptance example.',
    lead: 'A proposed change is easier to judge when both reviewers can see its source rule and expected result.',
    body: 'For a partial promotional return, the business reviewer checks the refund policy and the amount. The engineer checks the transaction fields, the calculation and the test. Both are reading the same example, which is what lets a correction be specific rather than a general worry.',

    whenToUse: [
      'A change is ready and the two reviewers would otherwise read it separately.',
      'The correct answer depends on a rule that is not in the code.',
      'A reviewer has said the change looks fine and you are not sure they checked the same thing you would.',
    ],
    bring: [
      'The source rule, and where it is written.',
      'The expected result for one concrete case.',
      'The fields the calculation reads, so the engineer can check it uses the right ones.',
      'Both reviewers, at the same example.',
    ],

    example: {
      heading: 'A partial return from a promotional bundle',
      body: `An item with a ${money(RETAIL_LINE.originalPrice)} original price carried ${money(RETAIL_LINE.allocatedDiscount)} of an allocated bundle discount. The policy refunds what was paid. The business reviewer checks the amount against the policy. The engineer checks which field the calculation read to get there, because two implementations produce ${money(expectedRefund())} today and only one still will after a price change.`,
      result: `${money(expectedRefund())}, from the recorded allocation rather than the current catalog price.`,
      convention: 'Tax and tender are out of scope for this example.',
    },
    artifact: (
      <ReviewComment author="A reviewer" role="on the proposed change">
        <p>
          This returns the right number for the case in the ticket, but it reads the current catalog price. Under the
          returns policy the refund is the amount paid on the original transaction, so this only agrees with the
          policy while the price has not moved.
        </p>
        <p>
          Can it read the allocated discount recorded on the transaction line instead, and can the test set a
          different catalog price so it fails if someone changes this back?
        </p>
      </ReviewComment>
    ),
    artifactNote:
      'A correction is specific because the reviewer had the rule and the expected result in front of them. Without those, the same comment is "are we sure about this?", which is a question the author cannot act on.',

    output: [
      'The proposed change on its own branch, in the review process the team already runs.',
      'One acceptance example both reviewers read, stated in the language of the rule.',
      'The references the run recorded, so a reviewer can see which policy passages informed it.',
      'Whatever the reviewers decide, which is the point: Kandryn does not approve or merge anything.',
    ],
    failureMode: {
      title: 'The change passes review because it returns the right number today.',
      body: 'An implementation that reads the wrong field agrees with the correct one on every case where the two fields happen to match. That covers the example in the ticket and usually the test as well. Nothing surfaces until the values diverge, by which time the change is months old and nobody is looking at it. The test has to make them differ.',
    },
    checklist: [
      'The business reviewer can state the rule the result follows from.',
      'The engineer can name the field the calculation read.',
      'A test exists where the wrong field would give a different answer.',
      'The acceptance example is written in the language of the rule, not of the code.',
      'Anything the reviewers could not settle is written down rather than assumed.',
    ],
    pilotMeasure:
      'Corrections requested before acceptance, and whether the business reviewer could judge the change without an engineer translating it.',

    related: [
      { label: 'Retail', href: '/industries/retail' },
      { label: 'How review and governance works', href: '/platform/review-governance' },
      { label: 'Lesson 3: evaluate a governed pilot', href: '/university/evaluate-a-governed-pilot' },
    ],
    metaTitle: 'Review a Change Against Requirements',
    metaDescription:
      'Two reviewers, one acceptance example. A worked retail refund, the review comment it makes possible, and the checklist that catches an implementation reading the wrong field.',
  },
];

export function useCaseBySlug(slug: string): UseCase | undefined {
  return USE_CASES.find((u) => u.slug === slug);
}
