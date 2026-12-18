/**
 * Nothing on screen or in a runbook says an M change is compliant, correct or
 * safe (M-3a). The prompts ask the models not to; this holds it for what they
 * write anyway. A sentence of model text that makes such a claim is replaced
 * by a fixed note, so a reader sees that something was removed and why.
 * Applied only to text about an M change.
 */

/** Words that make the claim, in any form a sentence is likely to use. */
const CLAIM = /\b(compliant|compliance|conforms?|conformant|correct|correctly|correctness|safe|safely|safety|guaranteed?|verified|validated|bug-free|error-free)\b/i;

export const CLAIM_REMOVED = "(Kandryn removed a sentence here that described the change as compliant, correct or safe.)";

/** Split into sentences and line breaks, keeping each separator with what it ends. */
function pieces(text: string): string[] {
  return text.match(/[^.!?\n]+[.!?]*[ \t]*\n?|\n/g) ?? [text];
}

/** The text with each claiming sentence replaced. Text with no claim is returned unchanged. */
export function scrubMClaims(text: string): string {
  if (!CLAIM.test(text)) return text;
  let lastRemoved = false;
  return pieces(text)
    .map((p) => {
      if (!CLAIM.test(p)) {
        if (p.trim() !== "") lastRemoved = false;
        return p;
      }
      const lead = /^\s*/.exec(p)?.[0] ?? "";
      const tail = /\s*$/.exec(p)?.[0] ?? "";
      // Two removed sentences in a row become one note.
      const note = lastRemoved ? "" : `${lead}${CLAIM_REMOVED}${tail}`;
      lastRemoved = true;
      return note || tail;
    })
    .join("");
}

/** True when the text still makes a claim (for tests and guards). */
export function makesMClaim(text: string): boolean {
  return CLAIM.test(text.split(CLAIM_REMOVED).join(""));
}

/**
 * Ranking's prose for an M suggestion, scrubbed: each dimension's reason, the
 * overall narrative and the confidence reason. The dimension names (one is
 * "correctness") are ranking's own labels, not a statement about the change.
 */
export function scrubMScoreBreakdown<T extends object | null | undefined>(breakdown: T): T {
  if (!breakdown) return breakdown;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(breakdown)) {
    if (typeof v === "string" && (k === "overallNarrative" || k === "confidenceReason")) out[k] = scrubMClaims(v);
    else if (v && typeof v === "object" && typeof (v as { reason?: unknown }).reason === "string") {
      out[k] = { ...(v as object), reason: scrubMClaims((v as { reason: string }).reason) };
    } else out[k] = v;
  }
  return out as T;
}
