import { test } from "node:test";
import assert from "node:assert/strict";
import { errorResponse, newReference } from "./errorResponse.js";
import { describeFailure } from "./failureCopy.js";

const RAW = [
  new Error('Failed query: select * from runs where user_id = $1\nparams: user_2abcDEF'),
  Object.assign(new Error("Unexpected token } in JSON at position 12"), { status: 400 }),
  Object.assign(new Error("request entity too large"), { statusCode: 413 }),
  "a thrown string",
  { message: "Bad credentials - https://docs.github.com/rest", status: 401 },
  null,
];

test("the catch-all never sends an error's own text", () => {
  for (const err of RAW) {
    const out = errorResponse(err, "abc123def456");
    const sent = JSON.stringify(out.body);
    for (const leak of ["Failed query", "user_2abc", "Unexpected token", "entity too large", "a thrown string", "Bad credentials", "github.com"]) {
      assert.ok(!sent.includes(leak), `${leak} leaked`);
    }
    assert.equal(out.body.reference, "abc123def456");
    assert.ok(out.body.error.endsWith("Reference: abc123def456."));
  }
});

test("a 5xx reads as server_error and logs as an error", () => {
  const out = errorResponse(new Error("boom"), "r1");
  assert.equal(out.status, 500);
  assert.equal(out.level, "error");
  assert.deepEqual(out.body.failure, describeFailure("server_error"));
  assert.equal(out.body.error, `${describeFailure("server_error").sentence} Reference: r1.`);
});

test("a 4xx keeps its status, reads as request_failed and logs as a warning", () => {
  const out = errorResponse(Object.assign(new Error("Unexpected token"), { status: 400 }), "r2");
  assert.equal(out.status, 400);
  assert.equal(out.level, "warn");
  assert.equal(out.body.failure.code, "request_failed");
});

test("an out-of-range or missing status is a 500", () => {
  assert.equal(errorResponse(Object.assign(new Error("x"), { status: 200 })).status, 500);
  assert.equal(errorResponse(Object.assign(new Error("x"), { status: "404" })).status, 500);
  assert.equal(errorResponse(undefined).status, 500);
});

test("an error already carrying failureCopy wording keeps it, rebuilt from our own table", () => {
  const forged = { code: "commit_head_moved", sentence: "SELECT secret", action: "raw" };
  const out = errorResponse(Object.assign(new Error("x"), { status: 409, failure: forged }), "r3");
  assert.equal(out.status, 409);
  assert.deepEqual(out.body.failure, describeFailure("commit_head_moved"));
  assert.ok(!JSON.stringify(out.body).includes("SELECT secret"));
  const unknownCode = errorResponse(Object.assign(new Error("x"), { status: 409, failure: { code: "not_a_code" } }), "r4");
  assert.equal(unknownCode.body.failure.code, "request_failed");
});

test("references are short hex and differ per call", () => {
  const a = newReference();
  assert.match(a, /^[0-9a-f]{12}$/);
  assert.notEqual(a, newReference());
});
