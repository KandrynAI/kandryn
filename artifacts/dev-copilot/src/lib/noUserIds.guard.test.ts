import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * No user id and no one else's email address is drawn on screen (TA-8, 4c).
 *
 * Responses still carry a user id where a route needs it as a handle (a member
 * row for remove and change role, a run's starter for the cancel rule), so the
 * check is on what a page DRAWS: any JSX expression or template string inside
 * a .tsx file whose value is a user id or an email field fails, unless it is
 * listed below with its reason.
 */

const SRC = join(fileURLToPath(new URL(".", import.meta.url)), "..");

function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "node_modules") tsxFiles(full, out);
    } else if (name.endsWith(".tsx")) out.push(full);
  }
  return out;
}

/** A user id or an email, by the field's name. */
const PERSON_FIELD = /(?:^|\.|\?\.)(userId|\w*UserId|overriddenBy|acknowledgedBy|triggeredBy|createdBy|email|emailAddress)$/;

/** `file: expression` that is drawn on purpose, each with its reason. */
const ALLOWED: Record<string, string> = {
  "components/layout/ContextPanel.tsx: user.primaryEmailAddress.emailAddress":
    "The signed-in person's own address from their session, in their own account footer. Not from an API response.",
  "components/layout/CommandRail.tsx: email":
    "The signed-in person's own address from their session, in their own account menu.",
  "components/settings/TeamTab.tsx: inv.email":
    "An open invitation, shown to admins of that workspace: the address the admin typed, before the person has a name.",
  "pages/TeamSetupPage.tsx: email":
    "The address being typed into an invite field.",
  "components/settings/TeamTab.tsx: email":
    "The address being typed into the invite field.",
};

function drawn(source: string): string[] {
  const out: string[] = [];
  // {expr} as a JSX child or attribute, and ${expr} in a template string. A
  // React `key` is never drawn, so it is not counted.
  for (const m of source.matchAll(/(key=)?(?:\{|\$\{)\s*([A-Za-z_$][\w$]*(?:(?:\?\.|\.)[A-Za-z_$][\w$]*)*)\s*\}/g)) {
    if (m[1]) continue;
    const expr = m[2]!;
    if (PERSON_FIELD.test(expr)) out.push(expr.replace(/\?\./g, "."));
  }
  return out;
}

test("no page draws a user id or someone else's email address", () => {
  const bad: string[] = [];
  for (const file of tsxFiles(SRC)) {
    const rel = relative(SRC, file).split("\\").join("/");
    for (const expr of drawn(readFileSync(file, "utf8"))) {
      const key = `${rel}: ${expr}`;
      if (!ALLOWED[key]) bad.push(key);
    }
  }
  assert.deepEqual(bad, [], `Drawn user ids or email fields:\n${bad.join("\n")}`);
});

test("the check catches what it is for", () => {
  assert.deepEqual(drawn("<span>{o.overriddenBy}</span>"), ["o.overriddenBy"]);
  assert.deepEqual(drawn("<span>{run?.approvedByUserId}</span>"), ["run.approvedByUserId"]);
  assert.deepEqual(drawn("title={`by ${m.userId}`}"), ["m.userId"]);
  assert.deepEqual(drawn("<span>{o.overriddenByName}</span>"), []);
});

test("every allowance is still needed", () => {
  const found = new Set<string>();
  for (const file of tsxFiles(SRC)) {
    const rel = relative(SRC, file).split("\\").join("/");
    for (const expr of drawn(readFileSync(file, "utf8"))) found.add(`${rel}: ${expr}`);
  }
  for (const key of Object.keys(ALLOWED)) assert.ok(found.has(key), `unused allowance: ${key}`);
});
