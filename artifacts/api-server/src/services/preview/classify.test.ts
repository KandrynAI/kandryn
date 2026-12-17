import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyChange, CONTENT_SCAN_CAP, type ClassifyFileInput } from "./classify.js";
import {
  API_RULES,
  CONFIG_RULES,
  DATABASE_RULES,
  IGNORE_RULES,
  INTEGRATION_RULES,
  QUERY_RULES,
  UI_RULES,
} from "./classifyRules.js";
import type { ChangePreviewKindName } from "../../../../../shared/types/changePreview.js";
import type { StackProfile } from "../../stack/detector.js";

/**
 * The change-preview classifier (PV-1).
 *
 * Fixtures are the four backend stacks and three frontend stacks the product
 * already recognises (`stack/detector.ts`), because the rule tables were
 * written against those and nothing else in the product knows about a fifth.
 * Every assertion is on the stored rule id, not just the kind: a file landing
 * in the right bucket for the wrong reason is a rule that will drift.
 */

const STACKS: Record<string, StackProfile> = {
  dotnet: {
    frontend: "none",
    backend: "dotnet",
    database: "sqlserver",
    language: "csharp",
    testFramework: "xunit",
    packageManager: "nuget",
  },
  javaSpring: {
    frontend: "angular",
    backend: "java-spring",
    database: "oracle",
    language: "java",
    testFramework: "junit",
    packageManager: "maven",
  },
  nodejs: {
    frontend: "react",
    backend: "nodejs",
    database: "postgresql",
    language: "typescript",
    testFramework: "jest",
    packageManager: "npm",
  },
  python: {
    frontend: "vue",
    backend: "python",
    database: "mysql",
    language: "python",
    testFramework: "pytest",
    packageManager: "pip",
  },
};

const f = (filePath: string, content = "x", op: ClassifyFileInput["op"] = "edit"): ClassifyFileInput => ({
  filePath,
  op,
  content,
});

/** Every (kind, rule id) pair the classifier produced, as "kind:rule". */
function pairs(files: ClassifyFileInput[], stack: StackProfile | null = null): string[] {
  const out: string[] = [];
  for (const k of classifyChange(files, stack).kinds) {
    for (const file of k.files) out.push(`${k.kind}:${file.rule}`);
  }
  return out.sort();
}

function kindsOf(files: ClassifyFileInput[], stack: StackProfile | null = null): ChangePreviewKindName[] {
  return classifyChange(files, stack).kinds.map((k) => k.kind);
}

/** The rule id stored for one file under one kind, or null. */
function ruleFor(
  file: ClassifyFileInput,
  kind: ChangePreviewKindName,
  stack: StackProfile | null = null,
): string | null {
  const k = classifyChange([file], stack).kinds.find((x) => x.kind === kind);
  return k?.files[0]?.rule ?? null;
}

// ---------------------------------------------------------------------------
// Rule table hygiene
// ---------------------------------------------------------------------------

test("every rule id is unique across the whole table", () => {
  const all = [
    ...IGNORE_RULES,
    ...DATABASE_RULES,
    ...API_RULES,
    ...UI_RULES,
    ...QUERY_RULES,
    ...INTEGRATION_RULES,
    ...CONFIG_RULES,
  ];
  const ids = all.map((r) => r.id);
  assert.deepEqual([...new Set(ids)].sort(), [...ids].sort(), "duplicate rule id");
  for (const r of all) {
    assert.ok(/^[a-z]+\.[a-z0-9_]+$/.test(r.id), `rule id is not kind.name: ${r.id}`);
    assert.ok(r.description.length > 0, `rule ${r.id} has no description`);
  }
});

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

test("database: a file under migrations/ is classified, not dropped", () => {
  // The whole reason EXCLUDED_PATH from baselineScanCore is not reused here.
  const res = classifyChange([f("db/migrations/0054_add_column.sql", "ALTER TABLE t ADD COLUMN c int;")]);
  assert.deepEqual(res.kinds.map((k) => k.kind), ["database"]);
  assert.equal(res.kinds[0].files[0].rule, "db.migration_path");
  assert.deepEqual(res.ignored, []);
});

test("database: each stack's own migration shape is recognised", () => {
  // A path under Migrations/ matches the path rule first: within a kind the
  // FIRST rule wins, so the stored id is deterministic.
  assert.equal(
    ruleFor(f("src/Migrations/20261209_AddClaims.cs", "migrationBuilder.AddColumn<int>(\"x\");"), "database", STACKS.dotnet),
    "db.migration_path",
  );
  assert.equal(
    ruleFor(f("src/Data/AddClaimsColumn.cs", "migrationBuilder.AddColumn<int>(\"x\");"), "database", STACKS.dotnet),
    "db.ef_core",
  );
  assert.equal(
    ruleFor(f("src/main/resources/db/changelog-1.0.xml", "<databaseChangeLog>"), "database", STACKS.javaSpring),
    "db.liquibase",
  );
  assert.equal(
    ruleFor(f("sql/V3__add_policy_table.sql", "create table policy(id int);"), "database", STACKS.javaSpring),
    "db.flyway",
  );
  assert.equal(
    ruleFor(f("lib/db/src/schema/claims.ts", 'export const claims = pgTable("claims", {});'), "database", STACKS.nodejs),
    "db.drizzle_schema",
  );
  assert.equal(
    ruleFor(f("app/db/versions/9ab.py", "from alembic import op\nop.add_column('t', c)"), "database", STACKS.python),
    "db.alembic",
  );
  assert.equal(
    ruleFor(f("claims/mig/0002_claim.py", "migrations.AddField(model_name='claim')"), "database", STACKS.python),
    "db.django_migration",
  );
  assert.equal(ruleFor(f("prisma/schema.prisma", "model A {}"), "database", STACKS.nodejs), "db.prisma_schema");
  assert.equal(
    ruleFor(f("sql/alter.sql", "ALTER TABLE claims ADD COLUMN paid boolean;"), "database"),
    "db.ddl_sql",
  );
});

test("database: a migration is NOT also counted as business behavior", () => {
  // An EF Core migration is a .cs file, so behavior.source would otherwise fire
  // and inflate the headline count a reviewer reads.
  const res = classifyChange([f("src/Migrations/20261209_Add.cs", "migrationBuilder.AddColumn<int>(\"x\");")], STACKS.dotnet);
  assert.deepEqual(res.kinds.map((k) => k.kind), ["database"]);
});

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

test("api: each stack's own endpoint shape is recognised", () => {
  assert.equal(
    ruleFor(f("src/Controllers/ClaimsController.cs", "[ApiController]\npublic class C : ControllerBase {}"), "api", STACKS.dotnet),
    "api.dotnet_controller",
  );
  assert.equal(
    ruleFor(f("src/Program.cs", "app.MapGet(\"/claims\", handler);"), "api", STACKS.dotnet),
    "api.dotnet_minimal",
  );
  assert.equal(
    ruleFor(f("src/main/java/com/x/ClaimResource.java", "@RestController\n@GetMapping(\"/c\")"), "api", STACKS.javaSpring),
    "api.spring",
  );
  assert.equal(
    ruleFor(f("src/routes/claims.ts", 'router.get("/claims", h);'), "api", STACKS.nodejs),
    "api.express",
  );
  assert.equal(
    ruleFor(f("src/claims.controller.ts", "@Controller('claims')"), "api", STACKS.nodejs),
    "api.nestjs",
  );
  assert.equal(
    ruleFor(f("app/main.py", '@app.get("/claims")'), "api", STACKS.python),
    "api.fastapi",
  );
  assert.equal(
    ruleFor(f("claims/urls.py", "urlpatterns = []"), "api", STACKS.python),
    "api.django_urls",
  );
  assert.equal(ruleFor(f("openapi.yaml", "openapi: 3.0.0"), "api"), "api.openapi");
  assert.equal(ruleFor(f("contracts/claim.proto", "service S {}"), "api"), "api.proto");
});

test("api: an openapi description is recognised from content under any name", () => {
  assert.equal(ruleFor(f("service-description.yaml", 'openapi: "3.1.0"'), "api"), "api.openapi");
});

test("api: the folder rule is weak and fires only when nothing better does", () => {
  const res = classifyChange([f("src/api/helpers.go", "package api")]);
  const api = res.kinds.find((k) => k.kind === "api");
  assert.equal(api?.files[0].rule, "api.folder");
  assert.equal(api?.files[0].weak, true);
  // The same file is still business behavior.
  assert.ok(res.kinds.some((k) => k.kind === "behavior"));
});

test("a controller is an API change AND a behavior change at once", () => {
  assert.deepEqual(
    pairs([f("src/Controllers/ClaimsController.cs", "[ApiController]")], STACKS.dotnet),
    ["api:api.dotnet_controller", "behavior:behavior.source"],
  );
});

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

test("ui: each frontend stack's component shape is recognised", () => {
  assert.equal(ruleFor(f("src/pages/Claims.tsx", "export default X"), "ui", STACKS.nodejs), "ui.component_file");
  assert.equal(
    ruleFor(f("src/app/claims/claims.component.ts", "@Component({})"), "ui", STACKS.javaSpring),
    "ui.component_file",
  );
  assert.equal(ruleFor(f("src/views/Claims.vue", "<template/>"), "ui", STACKS.python), "ui.component_file");
  assert.equal(ruleFor(f("Pages/Claims.razor", "<h1/>"), "ui", STACKS.dotnet), "ui.component_file");
  assert.equal(ruleFor(f("Views/Claims/Index.cshtml", "<h1/>"), "ui", STACKS.dotnet), "ui.component_file");
  assert.equal(ruleFor(f("templates/claims.html", "<h1/>"), "ui", STACKS.python), "ui.template_html");
  assert.equal(ruleFor(f("src/index.css", ":root{}"), "ui"), "ui.styles");
  assert.equal(ruleFor(f("tailwind.config.ts", "export default {}"), "ui"), "ui.style_config");
});

test("ui: a stylesheet is never counted as business behavior", () => {
  assert.deepEqual(kindsOf([f("src/index.scss", ".a{}")]), ["ui"]);
});

// ---------------------------------------------------------------------------
// Reports and queries
// ---------------------------------------------------------------------------

test("query: read surfaces and report definitions are recognised", () => {
  assert.equal(
    ruleFor(f("sql/vw_claims.sql", "CREATE OR REPLACE VIEW vw AS SELECT 1;"), "query"),
    "query.view_proc_func",
  );
  assert.equal(ruleFor(f("sql/monthly.sql", "SELECT a FROM b;"), "query"), "query.select_sql");
  assert.equal(ruleFor(f("Reports/Monthly.rdl", "<Report/>"), "query", STACKS.dotnet), "query.rdl");
  assert.equal(ruleFor(f("models/claims_daily.sql", "select * from {{ ref('x') }}"), "query"), "query.dbt_model");
  // A dbt model is always a select, so the specific rule has to be tested first
  // or it can never fire.
  assert.equal(ruleFor(f("analytics/claims.sql", "select * from {{ ref('x') }}"), "query"), "query.dbt_model");
});

test("query: a select-only script is a query, not a schema change", () => {
  assert.deepEqual(kindsOf([f("sql/monthly.sql", "SELECT a FROM b;")]), ["query"]);
});

test("query: DDL plus a select is a schema change, not a query", () => {
  assert.deepEqual(kindsOf([f("sql/x.sql", "CREATE TABLE t AS SELECT 1;")]), ["database"]);
});

test("query: the report-folder rule is weak", () => {
  const res = classifyChange([f("reporting/export.py", "x = 1")], STACKS.python);
  const q = res.kinds.find((k) => k.kind === "query");
  assert.equal(q?.files[0].rule, "query.report_folder");
  assert.equal(q?.files[0].weak, true);
});

// ---------------------------------------------------------------------------
// Integrations and messages
// ---------------------------------------------------------------------------

test("integration: schemas and broker calls are recognised", () => {
  assert.equal(ruleFor(f("schemas/claim.avsc", "{}"), "integration"), "integration.avro");
  assert.equal(ruleFor(f("wsdl/policy.xsd", "<xs:schema/>"), "integration"), "integration.xsd");
  assert.equal(ruleFor(f("wsdl/policy.wsdl", "<definitions/>"), "integration"), "integration.wsdl");
  assert.equal(ruleFor(f("contracts/claim.schema.json", "{}"), "integration"), "integration.json_schema");
  assert.equal(
    ruleFor(f("src/Publisher.cs", "var s = new ServiceBusSender();"), "integration", STACKS.dotnet),
    "integration.messaging_api",
  );
  assert.equal(
    ruleFor(f("src/main/java/com/x/Listener.java", "@KafkaListener(topics=\"t\")"), "integration", STACKS.javaSpring),
    "integration.messaging_api",
  );
});

test("integration: the messaging and folder rules are weak", () => {
  const msg = classifyChange([f("src/pub.ts", "await sqs.sendMessage(p);")], STACKS.nodejs);
  assert.equal(msg.kinds.find((k) => k.kind === "integration")?.files[0].weak, true);
  const folder = classifyChange([f("src/webhooks/stripe.ts", "export const h = 1;")], STACKS.nodejs);
  const found = folder.kinds.find((k) => k.kind === "integration")?.files[0];
  assert.equal(found?.rule, "integration.folder");
  assert.equal(found?.weak, true);
});

// ---------------------------------------------------------------------------
// Configuration and infrastructure
// ---------------------------------------------------------------------------

test("config: each stack's own configuration shape is recognised", () => {
  assert.equal(ruleFor(f("src/appsettings.Production.json", "{}"), "config", STACKS.dotnet), "config.dotnet_appsettings");
  assert.equal(ruleFor(f("src/Api.csproj", "<Project/>"), "config", STACKS.dotnet), "config.manifest");
  assert.equal(
    ruleFor(f("src/main/resources/application-prod.yml", "server:"), "config", STACKS.javaSpring),
    "config.spring",
  );
  assert.equal(ruleFor(f("pom.xml", "<project/>"), "config", STACKS.javaSpring), "config.manifest");
  assert.equal(ruleFor(f("package.json", "{}"), "config", STACKS.nodejs), "config.manifest");
  assert.equal(ruleFor(f("requirements.txt", "flask==3"), "config", STACKS.python), "config.manifest");
  assert.equal(ruleFor(f("pyproject.toml", "[tool]"), "config", STACKS.python), "config.manifest");
  assert.equal(ruleFor(f("infra/main.tf", "resource {}"), "config"), "config.terraform");
  assert.equal(ruleFor(f("infra/main.bicep", "resource x"), "config"), "config.bicep");
  assert.equal(ruleFor(f("Dockerfile", "FROM node"), "config"), "config.docker");
  assert.equal(ruleFor(f("docker-compose.yml", "services:"), "config"), "config.compose");
  assert.equal(ruleFor(f(".github/workflows/ci.yml", "on: push"), "config"), "config.ci");
  assert.equal(ruleFor(f("vercel.json", "{}"), "config"), "config.vercel");
  assert.equal(ruleFor(f(".env.example", "KEY="), "config"), "config.env");
});

test("config: requirements.txt is a manifest, not documentation", () => {
  // `.txt` is documentation by default, so this exclusion has to hold.
  const res = classifyChange([f("requirements.txt", "flask==3")], STACKS.python);
  assert.deepEqual(res.ignored, []);
  assert.deepEqual(res.kinds.map((k) => k.kind), ["config"]);
});

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

test("a real .env is classified by PATH only and its values are never read", () => {
  // The content here would match three content rules if it were ever read.
  const secret = "DATABASE_URL=postgres://u:p@h/db\napiVersion: v1\nkind: Secret\npgTable(\n";
  const res = classifyChange([f(".env.production", secret)], STACKS.nodejs);
  assert.deepEqual(res.kinds.map((k) => k.kind), ["config"]);
  assert.deepEqual(
    res.kinds[0].files.map((x) => x.rule),
    ["config.env"],
    "a content rule saw a real environment file",
  );
  // And nothing anywhere in the result carries the file's text.
  assert.ok(!JSON.stringify(res).includes("postgres://"));
});

// ---------------------------------------------------------------------------
// Ignores
// ---------------------------------------------------------------------------

test("docs only gives nothing to show", () => {
  const res = classifyChange([f("README.md", "# hi"), f("docs/guide.mdx", "x"), f("NOTICE", "x")]);
  assert.deepEqual(res.kinds, []);
  assert.deepEqual(res.unclassified, []);
  assert.deepEqual(
    res.ignored.map((i) => i.reason),
    ["documentation", "documentation", "documentation"],
  );
});

test("tests only gives nothing to show", () => {
  const res = classifyChange([
    f("src/services/claims.test.ts", "x"),
    f("tests/test_claims.py", "x"),
    f("src/test/java/com/x/ClaimTest.java", "x"),
    f("src/Api.Tests/ClaimTests.cs", "x"),
  ]);
  assert.deepEqual(res.kinds, []);
  assert.deepEqual([...new Set(res.ignored.map((i) => i.reason))], ["test file"]);
});

test("lockfiles, generated output and binary content are ignored with a reason", () => {
  const res = classifyChange([
    f("pnpm-lock.yaml", "x"),
    f("dist/bundle.js", "x"),
    f("src/api/client.gen.ts\u0000", "x"),
    f("src/logo.png", "PNG\u0000\u0000"),
  ]);
  const reasons = res.ignored.map((i) => i.reason);
  assert.ok(reasons.includes("lockfile"));
  assert.ok(reasons.includes("generated or vendored file"));
  assert.ok(reasons.includes("binary file"));
});

test("an empty file is ignored, but a delete never is", () => {
  const empty = classifyChange([f("src/a.ts", "   \n")]);
  assert.deepEqual(empty.ignored.map((i) => i.reason), ["empty file"]);

  const deleted = classifyChange([f("src/a.ts", "", "delete")]);
  assert.deepEqual(deleted.ignored, []);
  assert.deepEqual(deleted.kinds.map((k) => k.kind), ["behavior"]);
});

// ---------------------------------------------------------------------------
// Operations, caps and bad input
// ---------------------------------------------------------------------------

test("a delete classifies by path and keeps its operation", () => {
  const res = classifyChange([
    f("src/pages/Claims.tsx", "", "delete"),
    f("db/migrations/0001.sql", "", "delete"),
  ]);
  assert.deepEqual(res.kinds.map((k) => k.kind), ["behavior", "database", "ui"]);
  for (const k of res.kinds) {
    for (const file of k.files) assert.equal(file.op, "delete");
  }
});

test("a create keeps its operation", () => {
  const res = classifyChange([f("src/a.ts", "export const a = 1;", "create")]);
  assert.equal(res.kinds[0].files[0].op, "create");
});

test("an unknown operation is read as an edit rather than dropped", () => {
  const res = classifyChange([{ filePath: "src/a.ts", op: "rename" as never, content: "x" }]);
  assert.equal(res.kinds[0].files[0].op, "edit");
});

test("oversized content hits the cap and the file still classifies by path", () => {
  // The content says "drizzle schema"; past the cap no content rule may fire.
  const huge = "// pad\n".repeat(20_000) + 'pgTable("claims", {})';
  assert.ok(huge.length > CONTENT_SCAN_CAP);
  const res = classifyChange([f("lib/db/src/schema/claims.ts", huge)], STACKS.nodejs);
  assert.deepEqual(res.cappedPaths, ["lib/db/src/schema/claims.ts"]);
  assert.deepEqual(res.kinds.map((k) => k.kind), ["behavior"]);
  assert.equal(res.kinds[0].files[0].rule, "behavior.source");
});

test("a file just under the cap is still read", () => {
  const nearly = "// pad\n".repeat(100) + 'pgTable("claims", {})';
  assert.ok(nearly.length < CONTENT_SCAN_CAP);
  const res = classifyChange([f("lib/db/src/schema/claims.ts", nearly)], STACKS.nodejs);
  assert.deepEqual(res.cappedPaths, []);
  assert.ok(res.kinds.some((k) => k.kind === "database"));
});

test("a mixed change reports database, API and behavior together", () => {
  const res = classifyChange(
    [
      f("docs/db/0054_add_paid.sql", "ALTER TABLE claims ADD COLUMN paid boolean;"),
      f("src/routes/claims.ts", 'router.post("/claims/:id/pay", h);'),
      f("src/services/claimService.ts", "export function pay() {}"),
      f("README.md", "# docs"),
    ],
    STACKS.nodejs,
  );
  assert.deepEqual(res.kinds.map((k) => k.kind), ["behavior", "api", "database"]);
  assert.deepEqual(
    res.kinds.find((k) => k.kind === "behavior")?.files.map((x) => x.path),
    ["src/routes/claims.ts", "src/services/claimService.ts"],
  );
  assert.deepEqual(res.ignored.map((i) => i.path), ["README.md"]);
});

test("a file no rule claims is reported as unclassified, not dropped", () => {
  const res = classifyChange([f("weird.thing", "x")]);
  assert.deepEqual(res.kinds, []);
  assert.deepEqual(res.unclassified, ["weird.thing"]);
  assert.deepEqual(res.ignored, []);
});

test("paths are normalised: backslashes and a leading ./ or /", () => {
  const res = classifyChange([
    f("src\\pages\\Claims.tsx", "x"),
    f("./src/b.ts", "x"),
    f("/src/c.ts", "x"),
  ]);
  const paths = res.kinds.flatMap((k) => k.files.map((x) => x.path));
  assert.ok(paths.includes("src/pages/Claims.tsx"));
  assert.ok(paths.includes("src/b.ts"));
  assert.ok(paths.includes("src/c.ts"));
});

test("malformed input returns an empty result and never throws", () => {
  for (const bad of [null, undefined, [], "nope", 42, {}] as never[]) {
    const res = classifyChange(bad);
    assert.deepEqual(res, { kinds: [], ignored: [], unclassified: [], cappedPaths: [] });
  }
  const mixed = classifyChange([
    null as never,
    { filePath: "", op: "edit" } as ClassifyFileInput,
    { filePath: "   ", op: "edit" } as ClassifyFileInput,
    { op: "edit" } as never,
    f("src/a.ts", "x"),
  ]);
  assert.deepEqual(mixed.kinds.map((k) => k.kind), ["behavior"]);
});

test("no stored file carries any content", () => {
  const res = classifyChange(
    [f("src/a.ts", "const SECRET = 'do-not-store-me';"), f("sql/x.sql", "CREATE TABLE marker_value(id int);")],
    STACKS.nodejs,
  );
  const dumped = JSON.stringify(res);
  assert.ok(!dumped.includes("do-not-store-me"));
  assert.ok(!dumped.includes("marker_value"));
});

test("every kind is reachable, and always in canonical order", () => {
  const res = classifyChange(
    [
      f("src/a.ts", "export const a = 1;"),
      f("openapi.yaml", "openapi: 3.0.0"),
      f("db/migrations/1.sql", "create table t(id int);"),
      f("src/App.tsx", "export default X"),
      f("Reports/M.rdl", "<Report/>"),
      f("schemas/c.avsc", "{}"),
      f("Dockerfile", "FROM node"),
    ],
    STACKS.nodejs,
  );
  assert.deepEqual(res.kinds.map((k) => k.kind), [
    "behavior",
    "api",
    "database",
    "ui",
    "query",
    "integration",
    "config",
  ]);
  for (const k of res.kinds) assert.equal(k.detail, null);
});

test("M-1: a .m file is an M routine in an M repository and C-family source elsewhere", () => {
  const mStack: StackProfile = {
    frontend: "none",
    backend: "vista",
    database: "unknown",
    language: "m",
    testFramework: "none",
    packageManager: "none",
  };
  const routine = "ZZA ;test routine\n ;;1.0\n Q\n";
  const inM = classifyChange([f("Packages/X/Routines/ZZA.m", routine)], mStack);
  assert.deepEqual(inM.kinds.map((k) => k.kind), ["behavior"]);
  assert.equal(inM.kinds[0].files[0].rule, "behavior.m_routine");
  const elsewhere = classifyChange([f("ios/App/AppDelegate.m", "#import <UIKit/UIKit.h>\n")], STACKS.nodejs);
  assert.equal(elsewhere.kinds[0].files[0].rule, "behavior.source");
  const noStack = classifyChange([f("ios/App/AppDelegate.m", "#import <UIKit/UIKit.h>\n")]);
  assert.equal(noStack.kinds[0].files[0].rule, "behavior.source");
});
