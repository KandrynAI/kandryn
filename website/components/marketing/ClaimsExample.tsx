import { ReviewClock } from '@/components/marketing/visuals';
import { IllustrativeTag } from '@/components/marketing/ui';
import { CLAIMS_CLOCK, CLAIMS_RULE, countedDays, elapsedDays } from '@/lib/examples/claimsClock';

/**
 * The homepage example.
 *
 * Both controls are native <details>, so they open with a keyboard, survive
 * a failed script, and are announced as expandable without any aria of our
 * own. The rule and the result are plain HTML text above them: the point of
 * the section is lost if the number only exists inside a collapsed panel.
 */
export default function ClaimsExample() {
  return (
    <div className="panel panel-pad" style={{ marginTop: 32 }}>
      <IllustrativeTag />

      <dl className="kv" style={{ marginTop: 18 }}>
        <dt>Request</dt>
        <dd>Show the number of days a claim spent in review.</dd>
        <dt>Source</dt>
        <dd>Claims Operating Guide (fictional), section 4.2</dd>
        <dt>Operating rule</dt>
        <dd>{CLAIMS_RULE}</dd>
      </dl>

      <div style={{ marginTop: 26 }}>
        <ReviewClock
          caption="Two days in review, three waiting for documents, one more day in review."
          segments={CLAIMS_CLOCK}
        />
      </div>

      <p
        style={{
          marginTop: 22,
          paddingTop: 18,
          borderTop: '1px solid var(--color-divider)',
          fontSize: 20,
          fontWeight: 700,
          letterSpacing: '-0.015em',
          color: 'var(--color-accent-700)',
        }}
      >
        {countedDays()} review days across {elapsedDays()} elapsed days.
      </p>
      <p className="body-2" style={{ marginTop: 8 }}>
        Each interval is a whole number of elapsed days, and the intervals are contiguous, so elapsed is their sum.
      </p>

      <div className="cols-2" style={{ marginTop: 24 }}>
        <div>
          <h3 className="h3" style={{ fontSize: 16 }}>Business review</h3>
          <p className="body-2" style={{ marginTop: 6 }}>
            Does this match how our claims team measures review time?
          </p>
        </div>
        <div>
          <h3 className="h3" style={{ fontSize: 16 }}>Engineering review</h3>
          <p className="body-2" style={{ marginTop: 6 }}>
            Does the calculation exclude waiting periods and resume when review restarts?
          </p>
        </div>
      </div>

      <div style={{ marginTop: 26 }}>
        <details className="disclose">
          <summary>See the source rule</summary>
          <blockquote
            style={{
              margin: 0,
              padding: '14px 18px',
              background: 'var(--color-surface)',
              borderRadius: 'var(--radius-md)',
              borderLeft: '3px solid var(--color-accent-300)',
            }}
          >
            <p className="body-2" style={{ color: 'var(--color-text)' }}>
              &ldquo;A claim remains open while the carrier awaits requested documents. Time spent awaiting those
              documents is not counted as review time. The review clock resumes when the documents are received.&rdquo;
            </p>
            <footer className="body-2" style={{ marginTop: 10 }}>
              Claims Operating Guide (fictional), section 4.2. This excerpt is written for this page. It is not a
              real carrier document. In the product a run records a reference to the material it used, not the
              passage itself, so a reviewer sees which source informed the change rather than a quotation of it.
            </footer>
          </blockquote>
        </details>

        <details className="disclose">
          <summary>Inspect the proposed change</summary>
          <div>
            <p className="body-2">
              The calculation accumulates the intervals a claim spent in a review state and ignores the rest, instead
              of subtracting the open date from today.
            </p>
            <pre
              style={{
                margin: '14px 0 0',
                padding: '16px 18px',
                background: 'var(--color-neutral-900)',
                color: '#e6ecf3',
                borderRadius: 'var(--radius-md)',
                overflowX: 'auto',
                fontSize: 13,
                lineHeight: 1.65,
              }}
            >
{`reviewDays(claim) =
  sum of (end - start) for each interval
  where interval.state is "in review"`}
            </pre>
            <p className="body-2" style={{ marginTop: 16, fontWeight: 600, color: 'var(--color-text)' }}>
              Acceptance test
            </p>
            <p className="body-2" style={{ marginTop: 6 }}>
              Given {CLAIMS_CLOCK[0].days} days in review, then {CLAIMS_CLOCK[1].days} days awaiting documents, then{' '}
              {CLAIMS_CLOCK[2].days} day in review, the report shows {countedDays()} review days and {elapsedDays()}{' '}
              elapsed days.
            </p>
            <p className="body-2" style={{ marginTop: 10 }}>
              Fictional. The shape of a real proposal depends on your repository.
            </p>
          </div>
        </details>
      </div>
    </div>
  );
}
