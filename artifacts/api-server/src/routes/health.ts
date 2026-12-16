import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { modelsInUse } from "../services/modelSettings.js";

const router: IRouter = Router();

router.get("/healthz", async (req, res) => {
  // The model ids in use go to the log, for an admin checking what the deploy
  // calls: resolved as a call would resolve them (0055), so a switch the
  // scheduled job made shows here. Never into the response: ids live in server
  // code, settings and logs only.
  req.log.info({ models: await modelsInUse() }, "Health check");
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

// The same answer under the short name. Status only.
router.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

export default router;
