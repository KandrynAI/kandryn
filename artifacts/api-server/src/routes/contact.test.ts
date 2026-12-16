import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import pino from "pino";
import contactRouter from "./contact.js";

const body = {
  type: "request-access",
  name: "Test Person",
  email: "person@example.com",
  company: "Example Co",
};

async function post(): Promise<{ status: number; json: { error?: string; ok?: boolean } }> {
  const app = express();
  app.use(express.json());
  const log = pino({ level: "silent" });
  app.use((req, _res, next) => {
    (req as unknown as { log: typeof log }).log = log;
    next();
  });
  app.use(contactRouter);
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const res = await realFetch(`http://127.0.0.1:${port}/contact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as { error?: string; ok?: boolean } };
  } finally {
    server.close();
  }
}

const realFetch = globalThis.fetch;

test("no mail service configured: a failure, never success", async () => {
  delete process.env.RESEND_API_KEY;
  const r = await post();
  assert.equal(r.status, 503);
  assert.match(r.json.error ?? "", /try again/i);
});

test("the mail service refuses: a failure, never success", async () => {
  process.env.RESEND_API_KEY = "test-placeholder";
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) =>
    String(url).includes("127.0.0.1") ? realFetch(url, init) : new Response("{}", { status: 500 })) as typeof fetch;
  try {
    const r = await post();
    assert.ok(r.status >= 500, `status ${r.status}`);
    assert.notEqual(r.json.ok, true);
    assert.match(r.json.error ?? "", /try again/i);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.RESEND_API_KEY;
  }
});

test("sent: success", async () => {
  process.env.RESEND_API_KEY = "test-placeholder";
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) =>
    String(url).includes("127.0.0.1") ? realFetch(url, init) : new Response('{"id":"x"}', { status: 200 })) as typeof fetch;
  try {
    const r = await post();
    assert.equal(r.status, 201);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.RESEND_API_KEY;
  }
});
