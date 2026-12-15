import { Router, type IRouter } from "express";
import { z } from "zod/v4";
import { describeFailure } from "../services/failureCopy.js";

/**
 * POST /invites/preview: the invite landing page's one read, for a visitor
 * who is NOT signed in. Mounted before requireAuth (routes/index.ts).
 *
 * It answers with the workspace name of an open invite and nothing else: no
 * role, no email, no inviter, no member. A link that is unknown, used or
 * expired gets one identical 404, so a dead link says nothing about a
 * workspace. Accepting is unchanged and still needs a signed-in person whose
 * verified email matches (POST /invites/accept).
 *
 * The token is a credential. It travels in the body, never the URL, so no
 * request log carries it, and an error is logged by code only: a query error
 * can quote its parameters, and one of them is the token. Tokens are 256
 * random bits, so this endpoint is no guessing oracle.
 */

const Body = z.object({ token: z.string().min(1).max(200) });

export type PreviewInvite = (token: string) => Promise<{ teamName: string } | null>;

// Loaded on first use, so this file (and its test) can be imported without a
// database connection configured.
const defaultPreview: PreviewInvite = async (token) =>
  (await import("../services/teamService.js")).previewInvite(token);

export function makeInvitePreviewRouter(preview: PreviewInvite = defaultPreview): IRouter {
  const router: IRouter = Router();
  router.post("/invites/preview", async (req, res): Promise<void> => {
    const unavailable = () => {
      const failure = describeFailure("invite_unavailable");
      res.status(404).json({ error: failure.sentence, failure });
    };
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) {
      unavailable();
      return;
    }
    try {
      const found = await preview(parsed.data.token.trim());
      if (!found) {
        unavailable();
        return;
      }
      res.json({ teamName: found.teamName });
    } catch (err) {
      req.log.error({ code: (err as { cause?: { code?: string } })?.cause?.code ?? null }, "Invite preview failed");
      const failure = describeFailure("invite_check_failed");
      res.status(500).json({ error: failure.sentence, failure });
    }
  });
  return router;
}

export default makeInvitePreviewRouter();
