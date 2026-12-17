import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { z } from "zod/v4";
import { db, projectsTable } from "@workspace/db";
import { projectAccess } from "../services/access.js";
import { administersProject } from "../services/accessCore.js";
import { requireProjectAdmin } from "../services/settingsAccess.js";
import { describeFailure } from "../services/failureCopy.js";
import { isFeatureOnForProject } from "../services/edition.js";
import { knownPackagesForProject, parseOwnedPackages, storedOwnedPackages } from "../services/ownedPackages.js";
import * as audit from "../services/auditService.js";
import { parseReleaseSettings, storedReleaseSettings } from "../services/mGen/releaseSettings.js";

/**
 * The project's VistA settings (M-2c): the packages and routine name prefixes
 * its team owns. Reading follows the project (TA-1): anyone who may read the
 * project reads them, anyone else gets 404. Changing them is an admin of the
 * project's workspace; a member gets 403, never a silent no-op. Both answer
 * `applicable: false` / 409 where the project's workspace does not have the
 * M language pack, so the section is shown only where it means something.
 *
 * M-3a adds the release settings beside them (package version, the patch id
 * the work ships under, the site and programmer text for line 1 of a new
 * routine, and how test routines are named), changed by the same rule and
 * audited as their own action. A PUT carrying `release` changes only those;
 * one without it changes the owned list, as before.
 */
const router: IRouter = Router();

const Params = z.object({ id: z.coerce.number().int().positive() });
const Body = z.object({ owned: z.unknown(), release: z.unknown() });

router.get("/projects/:id/vista-settings", async (req, res): Promise<void> => {
  const params = Params.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid project id" });
    return;
  }
  const access = await projectAccess(req.userId, params.data.id);
  if (!access) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  if (!(await isFeatureOnForProject(access.project.id, "m_language_pack"))) {
    res.json({ applicable: false });
    return;
  }
  const [row] = await db
    .select({ owned: projectsTable.vistaOwned, release: projectsTable.vistaRelease })
    .from(projectsTable)
    .where(eq(projectsTable.id, access.project.id));
  res.json({
    applicable: true,
    owned: storedOwnedPackages(row?.owned),
    release: storedReleaseSettings(row?.release),
    knownPackages: await knownPackagesForProject(access.project.id),
    canEdit: administersProject(access),
  });
});

router.put("/projects/:id/vista-settings", async (req, res): Promise<void> => {
  const params = Params.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid project id" });
    return;
  }
  // Who may change it first: an outsider gets 404 and a member 403 whatever they send.
  const access = await requireProjectAdmin(req.userId, res, params.data.id);
  if (!access) return;
  if (!(await isFeatureOnForProject(access.project.id, "m_language_pack"))) {
    const failure = describeFailure("vista_settings_not_applicable");
    res.status(409).json({ error: failure.sentence, failure });
    return;
  }
  const body = Body.safeParse(req.body ?? {});
  if (body.success && req.body && typeof req.body === "object" && "release" in req.body) {
    const release = parseReleaseSettings(body.data.release ?? null);
    if (!release.ok) {
      const failure = describeFailure("vista_release_invalid");
      res.status(400).json({ error: failure.sentence, failure });
      return;
    }
    const [prev] = await db.select({ release: projectsTable.vistaRelease }).from(projectsTable).where(eq(projectsTable.id, access.project.id));
    const fromRelease = storedReleaseSettings(prev?.release);
    await db.update(projectsTable).set({ vistaRelease: release.value }).where(eq(projectsTable.id, access.project.id));
    audit.log({
      userId: req.userId,
      teamId: access.project.teamId ?? null,
      action: "project.vista_release_changed",
      entityType: "project",
      entityId: access.project.id,
      metadata: { name: access.project.name, from: fromRelease, to: release.value },
      ipAddress: audit.getIp(req),
      userAgent: req.headers["user-agent"],
    });
    req.log.info({ projectId: access.project.id }, "VistA release settings changed");
    res.json({ applicable: true, release: release.value, canEdit: true });
    return;
  }
  const parsed = body.success ? parseOwnedPackages(body.data.owned ?? null) : ({ ok: false } as const);
  if (!parsed.ok) {
    const failure = describeFailure("vista_owned_invalid");
    res.status(400).json({ error: failure.sentence, failure });
    return;
  }
  const [before] = await db.select({ owned: projectsTable.vistaOwned }).from(projectsTable).where(eq(projectsTable.id, access.project.id));
  const from = storedOwnedPackages(before?.owned);
  await db.update(projectsTable).set({ vistaOwned: parsed.value }).where(eq(projectsTable.id, access.project.id));
  audit.log({
    userId: req.userId,
    teamId: access.project.teamId ?? null,
    action: "project.vista_owned_changed",
    entityType: "project",
    entityId: access.project.id,
    metadata: { name: access.project.name, from, to: parsed.value },
    ipAddress: audit.getIp(req),
    userAgent: req.headers["user-agent"],
  });
  req.log.info({ projectId: access.project.id }, "Owned VistA packages changed");
  res.json({ applicable: true, owned: parsed.value, canEdit: true });
});

export default router;
