import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import pino from "pino";
import { Writable } from "node:stream";
import { makeInvitePreviewRouter, type PreviewInvite } from "./invitePreview.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const OPEN = "open-token-0123456789";
const SECRET_LOOKING = "tok-that-must-not-be-logged";

/** Drive the real router with a stub lookup; capture every log line. */
async function call(preview: PreviewInvite, body: unknown) {
  const lines: string[] = [];
  const log = pino(
    { level: "trace" },
    new Writable({ write(chunk, _enc, cb) { lines.push(String(chunk)); cb(); } }),
  );
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { log: typeof log }).log = log;
    next();
  });
  app.use(makeInvitePreviewRouter(preview));
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    // No Authorization header, no session cookie: a signed-out visitor.
    const res = await fetch(`http://127.0.0.1:${port}/invites/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown>, lines };
  } finally {
    server.close();
  }
}

const stub: PreviewInvite = async (token) => (token === OPEN ? { teamName: "Acme Claims" } : null);

test("the preview route is mounted before requireAuth", () => {
  const src = readFileSync(path.join(here, "index.ts"), "utf8");
  const preview = src.indexOf("router.use(invitePreviewRouter)");
  const auth = src.indexOf("router.use(requireAuth)");
  assert.ok(preview > 0 && auth > 0);
  assert.ok(preview < auth, "a signed-out visitor must reach it");
});

test("a signed-out visitor with an open link gets the workspace name and nothing else", async () => {
  const r = await call(stub, { token: OPEN });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { teamName: "Acme Claims" });
});

test("unknown, used, expired and malformed links all get one identical answer", async () => {
  // The stub returns null for anything that is not open, as previewInvite
  // does for unknown, used and expired alike (inviteCore.invitePreview).
  const answers = await Promise.all([
    call(stub, { token: "no-such-token" }),
    call(stub, { token: "a-used-token" }),
    call(stub, {}),
    call(stub, { token: "" }),
    call(stub, { token: "x".repeat(500) }),
  ]);
  for (const a of answers) {
    assert.equal(a.status, 404);
    assert.deepEqual(a.json, answers[0].json);
    assert.equal((a.json.failure as { code: string }).code, "invite_unavailable");
    assert.ok(!JSON.stringify(a.json).includes("Acme"), "nothing about a workspace");
  }
});

test("a failing lookup answers in copy, and logs neither the token nor the error text", async () => {
  const boom: PreviewInvite = async () => {
    const err = new Error(`Failed query: select ... where token = $1 params: ${SECRET_LOOKING}`);
    (err as unknown as { cause: { code: string } }).cause = { code: "57P01" };
    throw err;
  };
  const r = await call(boom, { token: SECRET_LOOKING });
  assert.equal(r.status, 500);
  assert.equal((r.json.failure as { code: string }).code, "invite_check_failed");
  assert.ok(!JSON.stringify(r.json).includes(SECRET_LOOKING));
  assert.ok(r.lines.length > 0, "the failure is logged");
  assert.ok(r.lines.every((l) => !l.includes(SECRET_LOOKING)), "the token never reaches a log line");
  assert.ok(r.lines.some((l) => l.includes("57P01")), "the code is logged");
});
