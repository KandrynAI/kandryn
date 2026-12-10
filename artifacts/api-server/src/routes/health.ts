import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { modelIdsInUse } from "../services/modelIds.js";

const router: IRouter = Router();

router.get("/healthz", (req, res) => {
  // The model ids in use go to the log, for an admin checking what the deploy
  // calls. Never into the response: ids live in server code and logs only.
  req.log.info({ models: modelIdsInUse() }, "Health check");
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

export default router;
