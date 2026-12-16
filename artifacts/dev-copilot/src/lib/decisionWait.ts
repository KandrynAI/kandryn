/**
 * Waiting on a plan decision the server acts on in the same request.
 *
 * Approving a parked plan, and saving an edited plan, now start the run on the
 * server inside the request that records the decision, so that request answers
 * only when the work is done: minutes, not milliseconds. The browser sends no
 * follow-up request any more, and a tab closed after the click loses nothing.
 *
 * The page still needs to know quickly whether the decision was taken. A
 * refusal (the second approver rule, someone else decided first) comes back
 * before any work starts, so this waits for whichever comes first: the answer,
 * or the run row showing the decision. Pure apart from the two callbacks, so it
 * can be tested without a browser.
 */

export const DECISION_POLL_MS = 1000;
/** Past this the page stops waiting and shows the run as it is. */
export const DECISION_WAIT_CAP_MS = 20_000;

export type DecisionOutcome<T> =
  /** The request answered (the work is finished, or it was not started here). */
  | { kind: 'answered'; value: T }
  /** The run row shows the decision; the work is going on in the request. */
  | { kind: 'started' }
  /** Neither within the cap. The page reads the run as it stands. */
  | { kind: 'pending' };

export interface DecisionWaitOptions {
  pollMs?: number;
  capMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Resolve with the answer, or once `decided()` reads true. A refusal that
 * arrives while waiting is thrown to the caller. Once this has resolved, a
 * later failure of `sent` is not the caller's: the run row records it.
 */
export async function waitForDecision<T>(
  sent: Promise<T>,
  decided: () => Promise<boolean>,
  opts: DecisionWaitOptions = {},
): Promise<DecisionOutcome<T>> {
  const pollMs = opts.pollMs ?? DECISION_POLL_MS;
  const capMs = opts.capMs ?? DECISION_WAIT_CAP_MS;
  const sleep = opts.sleep ?? realSleep;
  const answered = sent.then((value) => ({ kind: 'answered', value }) as const);
  // Nothing is left unhandled once this function has returned.
  answered.catch(() => {});
  for (let waited = 0; waited < capMs; waited += pollMs) {
    const first = await Promise.race([answered, sleep(pollMs).then(() => null)]);
    if (first) return first;
    if (await decided().catch(() => false)) return { kind: 'started' };
  }
  return { kind: 'pending' };
}
