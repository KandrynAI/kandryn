import { test } from "node:test";
import assert from "node:assert/strict";
import { idsInMetadata, isPersonKey, personKey, personLabel, scrubMetadata } from "./reportPeopleCore.js";

// Pure half only: scrubMetadata, idsInMetadata and personKey take no database.

test("person keys are recognised and relabelled", () => {
  for (const k of ["userId", "removedUserId", "targetUserId", "overriddenBy", "triggeredBy", "run_by_user_id"]) {
    assert.ok(isPersonKey(k), k);
  }
  for (const k of ["role", "runId", "inviteId", "name"]) assert.ok(!isPersonKey(k), k);
  assert.equal(personLabel("userId"), "person");
  assert.equal(personLabel("removedUserId"), "removed");
  assert.equal(personLabel("targetUserId"), "target");
  assert.equal(personLabel("overriddenBy"), "overriddenBy");
});

test("metadata loses addresses, raw error text and user ids, and gains names", () => {
  const meta = {
    email: "new.person@example.com",
    role: "member",
    emailSent: true,
    removedUserId: "user_abc123",
    nested: { targetUserId: "user_def456", note: "contact admin@example.org", count: 2 },
    error: "Failed query: select * from runs where user_id = $1",
    list: ["ok", "someone@example.com"],
  };
  const ids = idsInMetadata(meta);
  assert.deepEqual([...ids].sort(), ["user_abc123", "user_def456"]);
  const names = new Map([["user_abc123", "Ada Lovelace"], ["user_def456", "Grace Hopper"]]);
  const out = scrubMetadata(meta, names) as Record<string, unknown>;
  assert.deepEqual(out, {
    role: "member",
    removed: "Ada Lovelace",
    nested: { target: "Grace Hopper", count: 2 },
    list: ["ok"],
  });
  const json = JSON.stringify(out);
  assert.doesNotMatch(json, /@|user_abc123|user_def456|Failed query/);
});

test("an unknown person is named generically, never by id", () => {
  const out = scrubMetadata({ userId: "user_zzz" }, new Map()) as Record<string, unknown>;
  assert.deepEqual(out, { person: "Another member" });
});

test("a person key is opaque, stable and per workspace", () => {
  const a = personKey(1, "user_abc123");
  assert.equal(a, personKey(1, "user_abc123"));
  assert.notEqual(a, personKey(2, "user_abc123"));
  assert.doesNotMatch(a, /user_abc123/);
  assert.match(a, /^[0-9a-f]{16}$/);
});

test("the operator's audit entries show as Kandryn, never as another member (ED-1, M-2a)", async () => {
  // Nothing is queried: the operator is answered before any lookup. The pool
  // needs a URL to be built, never to be used here.
  process.env.DATABASE_URL ??= "postgres://unused@127.0.0.1:1/unused";
  const { displayName } = await import("./runClaims.js");
  const { OPERATOR_ACTOR, OPERATOR_NAME } = await import("./reportPeopleCore.js");
  assert.equal(OPERATOR_NAME, "Kandryn");
  assert.equal(await displayName(OPERATOR_ACTOR), "Kandryn");
});
