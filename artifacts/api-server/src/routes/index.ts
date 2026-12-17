import { Router, type IRouter } from "express";
import healthRouter from "./health.js";
import repositoriesRouter from "./repositories.js";
import tasksRouter from "./tasks.js";
import taskActionsRouter from "./taskActions.js";
import statsRouter from "./stats.js";
import reportsRouter from "./reports.js";
import auditRouter from "./audit.js";
import configRouter from "./config.js";
import projectsRouter from "./projects.js";
import runsRouter from "./runs.js";
import sequenceRouter from "./sequence.js";
import baselineRouter from "./baseline.js";
import reviewRouter from "./review.js";
import workItemsRouter from "./workItems.js";
import knowledgeRouter from "./knowledge.js";
import extJiraRouter from "./extJira.js";
import integrationsJiraRouter from "./integrationsJira.js";
import uiStyleRouter from "./uiStyle.js";
import testsRouter from "./tests.js";
import internalRouter from "./internal.js";
import waitlistRouter from "./waitlist.js";
import contactRouter from "./contact.js";
import teamsRouter from "./teams.js";
import invitePreviewRouter from "./invitePreview.js";
import { requireAuth } from "../middlewares/requireAuth.js";
import { attachTeam } from "../middlewares/team.js";
import domainRouter from "./domain.js";
import dependenciesRouter from "./dependencies.js";
import codeIndexRouter from "./codeIndex.js";
import vistaSettingsRouter from "./vistaSettings.js";
import runSecretsRouter from "./runSecrets.js";

const router: IRouter = Router();

// Public routes (no auth) — must be mounted BEFORE requireAuth.
router.use(waitlistRouter);
router.use(contactRouter);
// Cron dispatcher — no Clerk auth; guarded by CRON_SECRET bearer inside.
router.use(internalRouter);
// The Jira panel's routes (0043). Mounted here, before requireAuth, because
// the caller is Atlassian holding a Forge invocation token, not a browser
// holding a Clerk session — forgeAuth inside the router is their only gate.
router.use(extJiraRouter);
// Health checks: public, so an uptime monitor can reach them without a
// session. Status only ({status:"ok"}): no versions, hosts, counts or
// configuration. health.test.ts holds both the order and the body.
router.use(healthRouter);
// The invite landing page (invitePreview.ts): a visitor holding an invite
// link, not yet signed in, sees the workspace name of an open invite and
// nothing else. Accepting still requires sign-in and the email match.
router.use(invitePreviewRouter);

// All routes below require authentication
router.use(requireAuth);
// Attach the caller's team + role to every authenticated request (0017).
router.use(attachTeam);

router.use(teamsRouter);

router.use(repositoriesRouter);
router.use(projectsRouter);
router.use(runsRouter);
router.use(sequenceRouter);
router.use(baselineRouter);
router.use(reviewRouter);
router.use(workItemsRouter);
router.use(knowledgeRouter);
router.use(integrationsJiraRouter);
router.use(uiStyleRouter);
router.use(dependenciesRouter);
router.use(codeIndexRouter);
router.use(vistaSettingsRouter);
router.use(runSecretsRouter);
router.use(domainRouter);
router.use(testsRouter);
router.use(tasksRouter);
router.use(taskActionsRouter);
router.use(statsRouter);
router.use(reportsRouter);
router.use(auditRouter);
router.use(configRouter);

export default router;
