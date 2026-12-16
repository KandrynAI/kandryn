import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import pino from "pino";
import healthRouter from "./health.js";

const here = path.dirname(fileURLToPath(import.meta.url));

// The health checks must answer without a session: mounted before requireAuth.
test("health routes are mounted before requireAuth", () => {
  const src = readFileSync(path.join(here, "index.ts"), "utf8");
  const health = src.indexOf("router.use(healthRouter)");
  const auth = src.indexOf("router.use(requireAuth)");
  assert.ok(health > 0 && auth > 0, "both mounts are present");
  assert.ok(health < auth, "healthRouter is mounted before requireAuth");
  assert.equal(src.split("router.use(healthRouter)").length, 2, "mounted once");
});

// With no sign-in at all, both answer 200 with status only.
test("health answers 200 with status only, no sign-in", async () => {
  const app = express();
  const log = pino({ level: "silent" });
  app.use((req, _res, next) => {
    (req as unknown as { log: typeof log }).log = log;
    next();
  });
  app.use(healthRouter);
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    for (const p of ["/healthz", "/health"]) {
      const res = await fetch(`http://127.0.0.1:${port}${p}`);
      assert.equal(res.status, 200, p);
      const body = await res.json();
      // Exactly the status: no versions, hosts, counts or configuration.
      assert.deepEqual(body, { status: "ok" }, p);
    }
  } finally {
    server.close();
  }
});
