/**
 * What the run page says about the secrets check (SD-2). Kept out of the .tsx
 * so it can be tested. The check is a pattern match on the lines the change
 * added; it never shows the matched text, and it is separate from the
 * security scan: it changes no gate, count or Scan again.
 */
import type { RunSecrets, SecretKind } from '../services/api';
import { failureFromBody } from './runFailures.ts';

export const SECRET_KIND_LABEL: Record<SecretKind, string> = {
  private_key: 'Private key',
  cloud_access_key: 'Cloud provider access key',
  source_host_token: 'Source host token',
  payment_key: 'Payment provider key',
  messaging_key: 'Messaging provider key',
  connection_string: 'Connection string with a password',
};

export const SECRET_HEADING = 'Possible secret in an added line';
export const SECRET_ACTION = 'Remove it from the code and rotate it with its provider: the branch already holds it.';
export const SECRETS_NONE = 'No possible secrets in the added lines.';
export const SECRETS_SEPARATE = 'This check looks for known key formats in the added lines. It is separate from the security scan and does not change its result.';
export const SECRETS_LOADING = 'Checking the added lines for secrets.';
export const SECRETS_COULD_NOT_RUN = 'The check for secrets in the added lines could not run.';
export const SECRETS_COULD_NOT_RUN_ACTION = 'The security scan is not affected. Reload the page to try again.';

export type SecretsView =
  | { kind: 'hidden' }
  | { kind: 'loading'; text: string }
  | { kind: 'error'; sentence: string; action: string; reference: string | null }
  | {
      kind: 'checked';
      found: Array<{ key: string; where: string; label: string }>;
      none: string | null;
      notChecked: string[];
    };

/** One line per file the check did not read, and why. */
function notCheckedLine(n: { filePath: string; reason: 'env_file' | 'never_read' | 'no_diff' }): string {
  if (n.reason === 'env_file') return `Not checked: ${n.filePath}. Files named .env are never read.`;
  if (n.reason === 'never_read') return `Not checked: ${n.filePath}. Kandryn never reads this kind of file.`;
  return `Not checked: ${n.filePath}. The change was stored without its line-by-line diff.`;
}

/**
 * The view for every state: loading, the request failing, the check failing
 * on the server, nothing committed (hidden), none found, and found.
 */
export function secretsView(state: { loading: boolean; error: unknown; data: RunSecrets | undefined }): SecretsView {
  if (state.loading) return { kind: 'loading', text: SECRETS_LOADING };
  if (state.error) {
    const f = failureFromBody((state.error as { body?: unknown } | null)?.body);
    return { kind: 'error', sentence: f?.sentence ?? SECRETS_COULD_NOT_RUN, action: f?.action ?? SECRETS_COULD_NOT_RUN_ACTION, reference: null };
  }
  const d = state.data;
  if (!d || d.status === 'not_committed') return { kind: 'hidden' };
  if (d.status === 'failed') {
    const f = failureFromBody(d);
    return {
      kind: 'error',
      sentence: f?.sentence ?? SECRETS_COULD_NOT_RUN,
      action: f?.action ?? SECRETS_COULD_NOT_RUN_ACTION,
      reference: typeof d.reference === 'string' ? d.reference : null,
    };
  }
  const found = d.results.map((r) => ({
    key: `${r.filePath}:${r.line}:${r.secretKind}`,
    where: `${r.filePath}:${r.line}`,
    label: SECRET_KIND_LABEL[r.secretKind] ?? 'Secret',
  }));
  return {
    kind: 'checked',
    found,
    none: found.length === 0 ? SECRETS_NONE : null,
    notChecked: d.notChecked.map(notCheckedLine),
  };
}
