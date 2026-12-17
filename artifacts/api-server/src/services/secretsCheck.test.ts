import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { checkAddedLines, isEnvFile, type CheckedFile } from "./secretsCheck.js";
import { computeFileDiff } from "./diffService.js";

/**
 * SD-2: the secrets check. Every fake value here is assembled at run time, so
 * no secret-shaped literal sits in the repository.
 */

const rep = (c: string, n: number) => c.repeat(n);
const mix = (n: number) => Array.from({ length: n }, (_, i) => "aB3dE7gH9kLmN2pQrS5tUvW8xYz4"[i % 28]).join("");
const hex = (n: number) => Array.from({ length: n }, (_, i) => "0123456789abcdef"[(i * 7 + 3) % 16]).join("");

/** One fake value per kind, each on a line as code would write it. */
export const FAKES = {
  private_key: `const k = "-----BEGIN ${"RSA"} PRIVATE KEY-----";`,
  cloud_aws: `aws_id = "${"AK" + "IA"}${"Q7RTW2ZK9PLM4XJD"}"`,
  cloud_google: `key: "${"AI" + "za"}${mix(35)}"`,
  cloud_azure: `"DefaultEndpointsProtocol=https;AccountName=acme;${"Account" + "Key"}=${mix(86)}==;"`,
  host_github: `token = "${"gh" + "p_"}${mix(36)}"`,
  host_fine: `token = "${"github" + "_pat_"}${mix(70)}"`,
  host_gitlab: `token = "${"gl" + "pat-"}${mix(20)}"`,
  payment: `stripe("${"sk" + "_live_"}${mix(24)}")`,
  messaging_slack: `slack = "${"xo" + "xb-"}${mix(12)}-${mix(12)}"`,
  messaging_hook: `url = "${"https://hooks.slack.com/services/"}T${"0ABC1DEF2"}/B${"0GHI3JKL4"}/${mix(24)}"`,
  messaging_twilio: `twilio = "${"S" + "K"}${hex(32)}"`,
  messaging_sendgrid: `sg = "${"S" + "G."}${mix(22)}.${mix(43)}"`,
  conn_uri: `DB = "${"postgres" + "://"}app:${"Wq8" + "zLm2Vr"}@db.internal:5432/app"`,
  conn_kv: `"Server=db.internal;Database=app;User Id=app;${"Pass" + "word"}=${"Wq8" + "zLm2Vr"};"`,
} as const;

const KIND: Record<keyof typeof FAKES, string> = {
  private_key: "private_key",
  cloud_aws: "cloud_access_key",
  cloud_google: "cloud_access_key",
  cloud_azure: "cloud_access_key",
  host_github: "source_host_token",
  host_fine: "source_host_token",
  host_gitlab: "source_host_token",
  payment: "payment_key",
  messaging_slack: "messaging_key",
  messaging_hook: "messaging_key",
  messaging_twilio: "messaging_key",
  messaging_sendgrid: "messaging_key",
  conn_uri: "connection_string",
  conn_kv: "connection_string",
};

const created = (filePath: string, content: string): CheckedFile => ({ filePath, op: "create", content, diff: null });
const edited = (filePath: string, before: string, after: string): CheckedFile => ({
  filePath,
  op: "edit",
  content: after,
  diff: computeFileDiff(before, after).hunks,
});

test("each kind is found on an added line, with its file and line", () => {
  for (const [name, line] of Object.entries(FAKES) as Array<[keyof typeof FAKES, string]>) {
    const r = checkAddedLines([created("src/config.ts", `// one\n${line}\n`)]);
    assert.deepEqual(r.results, [{ kind: "secret", secretKind: KIND[name], filePath: "src/config.ts", line: 2 }], name);
    // And on a line an edit adds.
    const e = checkAddedLines([edited("src/config.ts", "a\nb\n", `a\n${line}\nb\n`)]);
    assert.deepEqual(e.results.map((x) => [x.secretKind, x.line]), [[KIND[name], 2]], `${name} (edit)`);
  }
});

test("the same text on an unchanged or removed line is not reported", () => {
  for (const line of Object.values(FAKES)) {
    const unchanged = checkAddedLines([edited("src/config.ts", `${line}\nold\n`, `${line}\nnew\n`)]);
    assert.deepEqual(unchanged.results, []);
    const removed = checkAddedLines([edited("src/config.ts", `${line}\nkeep\n`, "keep\n")]);
    assert.deepEqual(removed.results, []);
  }
});

test("obvious placeholders and values read from the environment are not reported", () => {
  const lines = [
    `aws_id = "${"AK" + "IA"}IOSFODNN7EXAMPLE"`,
    `token = "${"gh" + "p_"}${rep("x", 36)}"`,
    `stripe("${"sk" + "_live_"}your_api_key_goes_here_123")`,
    `DB = "${"postgres" + "://"}app:\${process.env.DB_PASSWORD}@db/app"`,
    `DB = "${"postgres" + "://"}app:changeme@db/app"`,
    `DB = "${"postgres" + "://"}app:<password>@db/app"`,
    `"Server=db;${"Pass" + "word"}={{db_password}};"`,
    `"Server=db;${"Pass" + "word"}=$DB_PASSWORD;"`,
    `token = "${"gh" + "p_"}${rep("a", 36)}"`,
    `twilio = "${"S" + "K"}${rep("0", 32)}"`,
  ];
  for (const l of lines) assert.deepEqual(checkAddedLines([created("a.ts", l)]).results, [], l);
  // A hardcoded fallback beside an environment read is still reported.
  const fallback = `const t = process.env.GH_TOKEN || "${"gh" + "p_"}${mix(36)}";`;
  assert.equal(checkAddedLines([created("a.ts", fallback)]).results.length, 1);
});

test("a .env file is never read, whatever its content", () => {
  for (const p of [".env", ".env.local", "config/.env.production", ".ENV", "app\\.env.test"]) {
    assert.ok(isEnvFile(p), p);
    const file = {
      filePath: p,
      op: "create" as const,
      diff: null,
      get content(): string {
        throw new Error("the content of a .env file was read");
      },
    };
    const r = checkAddedLines([file]);
    assert.deepEqual(r.results, []);
    assert.deepEqual(r.notChecked, [{ filePath: p, reason: "env_file" }]);
    assert.equal(r.filesChecked, 0);
  }
  for (const p of ["src/env.ts", "environment.ts", "docs/dotenv.md", "src/.envoy/config.yaml"]) assert.ok(!isEnvFile(p) || p.includes("/.env"), p);
});

test("an env template is checked like any readable file: a secret on an added line is reported", () => {
  for (const p of [".env.example", "api/.env.sample", "deploy/.ENV.Defaults"]) {
    assert.equal(isEnvFile(p), false, p);
    const r = checkAddedLines([edited(p, "A=\n", `A=\n${FAKES.host_github}\n`)]);
    assert.deepEqual(r.results.map((x) => [x.filePath, x.line]), [[p, 2]], p);
    assert.deepEqual(r.notChecked, [], p);
  }
});

test("an edit with no stored diff is reported as not checked, never read whole; a delete has nothing added", () => {
  const r = checkAddedLines([
    { filePath: "a.ts", op: "edit", content: FAKES.payment, diff: null },
    { filePath: "b.ts", op: "delete", content: null, diff: null },
  ]);
  assert.deepEqual(r.results, []);
  assert.deepEqual(r.notChecked, [{ filePath: "a.ts", reason: "no_diff" }]);
  assert.equal(r.filesChecked, 0);
});

/** Every way the value could leak: itself, any 6 characters of it, and common hashes and encodings of it. */
export function leakForms(value: string): string[] {
  const forms = [value];
  for (let i = 0; i + 6 <= value.length; i++) forms.push(value.slice(i, i + 6));
  for (const alg of ["sha256", "sha1", "md5", "sha512"]) {
    forms.push(createHash(alg).update(value).digest("hex"), createHash(alg).update(value).digest("base64"));
  }
  forms.push(Buffer.from(value).toString("base64"));
  return forms;
}

test("the matched value, any part of it and any hash of it appear nowhere in the result", () => {
  const value = `${"gh" + "p_"}${mix(36)}`;
  const r = checkAddedLines([created("src/deploy.ts", `export const token = "${value}";\n`)]);
  assert.equal(r.results.length, 1);
  const out = JSON.stringify(r);
  for (const f of leakForms(value)) assert.ok(!out.includes(f), `result carries "${f.slice(0, 3)}…"`);
  assert.deepEqual(Object.keys(r.results[0]).sort(), ["filePath", "kind", "line", "secretKind"]);
});

test("one result per kind per line, and none for ordinary code", () => {
  const two = `${FAKES.payment} ${FAKES.payment}`;
  assert.equal(checkAddedLines([created("a.ts", two)]).results.length, 1);
  const ordinary = [
    "const sk_live = process.env.STRIPE_KEY;",
    "SELECT * FROM users WHERE id = $1",
    "const url = `postgres://${user}:${password}@${host}/db`;",
    "skip_test_suite_for_now();",
    "-----BEGIN PUBLIC KEY-----",
    "-----BEGIN CERTIFICATE-----",
  ];
  for (const l of ordinary) assert.deepEqual(checkAddedLines([created("a.ts", l)]).results, [], l);
});
