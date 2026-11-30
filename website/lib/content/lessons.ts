/**
 * Kandryn University: three lessons, each finishable on the website.
 *
 * Lesson text, an exercise, and a sample answer on every page. A lesson that
 * sends the reader somewhere else to do the exercise is a brochure for a
 * course, not a course.
 */

export interface Lesson {
  slug: string;
  n: number;
  title: string;
  audience: string;
  minutes: string;
  /** What the reader should be able to do afterwards. One sentence. */
  objective: string;
  lesson: string;
  /** A worked case inside the lesson, so the exercise is not the first
   *  concrete thing on the page. */
  worked: { heading: string; body: string; result: string };
  exercise: string;
  /** Plain text for lessons 1 and 2; lesson 3 renders its own scorecard. */
  sampleAnswer?: string;
  related?: { label: string; href: string }[];
  metaDescription: string;
}

export const LESSONS: Lesson[] = [
  {
    slug: 'choose-your-first-business-change',
    n: 1,
    title: 'Choose your first business change.',
    audience: 'Business sponsors, product owners, and analysts',
    minutes: '6 min',
    objective: 'Produce a scoped request with a source rule and an expected result.',
    lesson:
      'Choose a change small enough for a business owner and an engineer to review together. Identify who owns the rule, where it is written, and one example that would reveal an incorrect implementation. If the team cannot agree on the expected result, clarify the operating rule before evaluating any proposal. A request that passes this test gives both reviewers a clear decision; one that does not will produce an argument about what was asked for, after the work is done.',
    worked: {
      heading: 'From a wish to a request',
      body: '"Improve claims reporting" is a wish. It names no measure, no source and no expected result, so two people can both deliver it and disagree. Narrowing it to one measure, naming the document that defines it, and attaching one case with the answer you expect turns it into something a reviewer can accept or reject.',
      result: 'Show review days on the claims operations report, as defined in the claims operating guide, section 4.2.',
    },
    exercise:
      'Turn "improve claims reporting" into a testable request. Write one sentence describing the change, identify its source, and give one example with the result you expect.',
    sampleAnswer:
      'Show claim review days on the operations report. The source is the claims operating guide. Two days in review, three waiting for documents, and one more day in review should produce three review days across six elapsed days.',
    related: [{ label: 'Property & Casualty Insurance', href: '/industries/property-casualty-insurance' }],
    metaDescription:
      'Lesson 1: how to scope a first business change so both a business reviewer and an engineer can reach a clear decision.',
  },
  {
    slug: 'from-context-to-code',
    n: 2,
    title: 'Take a request from context to code.',
    audience: 'Engineers and architects',
    minutes: '8 min',
    objective: 'Trace an implementation decision back to a documented rule.',
    lesson:
      'Read the acceptance criteria and inspect the source material selected for the change. Identify which states, fields or dates determine the outcome. Compare the proposal with the expected example and check how it fits the existing repository. The question worth holding onto is not whether the code looks right: it is which field the code read, and whether a test exists where reading the wrong one would give a different answer.',
    worked: {
      heading: 'Two implementations that agree today',
      body: 'A refund path can read the discount recorded on the original transaction line, or recompute it from the current catalog price. Both return the same amount while the price has not moved, which covers the case in the ticket and usually the test as well. The two diverge the first time somebody reprices the item, months later, with nobody looking.',
      result: 'The test has to set a different catalog price, or it is not testing the thing that matters.',
    },
    exercise:
      'A report counts review time by subtracting the claim-open date from today, for every claim. Find the error. Then explain why only changing the start date still fails when a claim has several waiting intervals.',
    sampleAnswer:
      'Subtracting from the open date counts elapsed time, which includes every period spent waiting for documents. Moving the start date forward fixes one case and no others: the measure has to accumulate the intervals spent in review states and skip the rest, so a claim with two waiting periods still needs both excluded. Test the transition where review resumes after documents arrive, with at least two pauses in the fixture.',
    related: [
      { label: 'How Kandryn works', href: '/how-it-works' },
      { label: 'Integrations', href: '/integrations' },
    ],
    metaDescription:
      'Lesson 2: trace a request from its source rule to the proposed implementation, and decide whether the proposal is ready.',
  },
  {
    slug: 'evaluate-a-governed-pilot',
    n: 3,
    title: 'Evaluate a governed pilot.',
    audience: 'Engineering leads, security reviewers, and business sponsors',
    minutes: '9 min',
    objective: 'Produce a pilot scorecard that keeps measured evidence apart from expectations.',
    lesson:
      'Agree the baseline and the acceptance criteria before the run, not after. Record clarification effort, time to the first reviewable proposal, reviewer corrections, the checks that were performed, and the final decision with its owner. Keep reviewer effort separate from elapsed time: a proposal that arrives in an hour and takes two days of argument to accept is not a fast result, and a scorecard that records only the hour will say it was. Distinguish a generated test from an executed one, and an executed one from your own CI.',
    worked: {
      heading: 'Two numbers that are not the same number',
      body: 'Time to a reviewable proposal measures the machine. Clarification effort measures how well the request was written. A pilot that improves the first and ignores the second moves work from one place to another and reports it as a gain. Record both, from the same work item, and compare them with how that work goes on your team today.',
      result: 'A baseline agreed in advance is the only thing that makes either number mean anything.',
    },
    exercise:
      'Build a pilot scorecard with a column for each measure and its owner: baseline, time to a reviewable proposal, clarification effort, reviewer corrections, checks performed and acceptance decision. The blank one below is usable as it stands.',
    related: [{ label: 'Pilot Guide', href: '/resources/pilot-guide' }],
    metaDescription:
      'Lesson 3: build a pilot scorecard so your team judges Kandryn against a baseline it agreed in advance.',
  },
];

export function lessonBySlug(slug: string): Lesson | undefined {
  return LESSONS.find((l) => l.slug === slug);
}
