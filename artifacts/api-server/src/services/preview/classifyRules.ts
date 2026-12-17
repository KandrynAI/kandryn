/**
 * The rule tables behind the change preview (PV-1).
 *
 * Pure data and pure predicates. No I/O, no model call, no customer code
 * execution — content is read as text and matched with regular expressions,
 * nothing more.
 *
 * Three decisions worth knowing before editing this file.
 *
 * 1. PATH AND CONTENT FIRST, STACK SECOND. A rule may consult the stack
 *    profile to sharpen itself but must never REQUIRE it. `stack_profile` is
 *    `has("angular.json") ? angular : has("vue.config") ? vue :
 *    has("package.json") ? react : none`, so every repository with a
 *    package.json reports react — a classifier gated on it would be wrong on
 *    most repositories. No rule here depends on it today; the field is
 *    threaded through so a later rule can.
 *
 * 2. `EXCLUDED_PATH` FROM `baselineScanCore.ts` IS NOT USED, AND MUST NOT BE.
 *    It excludes `migrations/`, which is correct for a security scan and
 *    exactly backwards here: a migration is the single most important thing a
 *    reviewer wants flagged. The ignore rules below are their own list.
 *
 * 3. `isUiFile`/`isStylingFile` FROM `uiStyle/styleGuide.ts` ARE NOT REUSED,
 *    although they are importable and side-effect free. `isUiFile` requires a
 *    `uiRoot` and omits `.cshtml`; `isStylingFile` answers "does committing
 *    this invalidate the stored style profile", which is a different question
 *    from "is this a screen change". Coupling the two would make a change to
 *    either feature silently change the other.
 */

import type { ChangePreviewKindName, ChangePreviewOp } from "../../../../../shared/types/changePreview.js";
import type { StackProfile } from "../../stack/detector.js";
import { isEnvTemplate } from "../../../../../shared/types/neverRead.js";

/** One file, prepared once so each rule does not re-derive the same parts. */
export interface RuleFile {
  /** Normalised: no leading "./" or "/". */
  path: string;
  lower: string;
  base: string;
  baseLower: string;
  /** Lowercase extension including the dot, or "" when there is none. */
  ext: string;
  /** Lowercase path segments, directories and the file name. */
  segments: string[];
  op: ChangePreviewOp;
  /** Capped text, or "" when unavailable (a delete, oversize, binary, a real .env). */
  content: string;
  hasContent: boolean;
  stack: StackProfile | null;
}

export interface Rule {
  /** Stable id stored on every match. Never renamed; add a new id instead. */
  id: string;
  /** Short human description, for this file and for a later PR's labels. */
  description: string;
  /** A folder name or an annotation regex: suggestive, not established. */
  weak?: boolean;
  match: (f: RuleFile) => boolean;
}

export interface IgnoreRule extends Rule {
  /** Stored verbatim as `ignored[].reason`. */
  reason: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const hasSegment = (f: RuleFile, ...names: string[]): boolean =>
  f.segments.slice(0, -1).some((s) => names.includes(s));

const extIn = (f: RuleFile, ...exts: string[]): boolean => exts.includes(f.ext);

/** A DDL statement that changes a table or an index. */
const SQL_TABLE_DDL = /\b(create|alter|drop)\s+(?:unique\s+)?(?:table|index)\b/i;
/** A DDL statement that changes a read surface rather than storage. */
const SQL_READ_DDL = /\b(create|alter|replace)\s+(?:or\s+replace\s+)?(?:materialized\s+)?(view|procedure|proc|function)\b/i;
const SQL_SELECT = /(^|\s|\()select\s/i;

// ---------------------------------------------------------------------------
// Ignore rules — evaluated FIRST. A match stops classification for that file.
// ---------------------------------------------------------------------------

export const IGNORE_RULES: IgnoreRule[] = [
  {
    id: "ignore.binary",
    description: "Content is not text",
    reason: "binary file",
    match: (f) => f.content.includes("\u0000"),
  },
  {
    id: "ignore.lockfile",
    description: "Dependency lockfile",
    reason: "lockfile",
    match: (f) =>
      [
        "pnpm-lock.yaml",
        "package-lock.json",
        "npm-shrinkwrap.json",
        "yarn.lock",
        "bun.lockb",
        "gemfile.lock",
        "poetry.lock",
        "pdm.lock",
        "uv.lock",
        "cargo.lock",
        "composer.lock",
        "go.sum",
        "packages.lock.json",
        "paket.lock",
        "pipfile.lock",
      ].includes(f.baseLower),
  },
  {
    id: "ignore.generated",
    description: "Generated or vendored output",
    reason: "generated or vendored file",
    match: (f) =>
      hasSegment(f, "node_modules", "dist", "build", "out", ".next", ".nuxt", "vendor", "coverage", "__snapshots__", "__pycache__", "obj", "bin", "target") ||
      /\.(min\.js|min\.css|map|d\.ts)$/i.test(f.baseLower) ||
      /\.(g|generated|designer)\.cs$/i.test(f.baseLower) ||
      /(_pb2(_grpc)?\.py|\.pb\.go|_pb\.(ts|js)|\.pb\.cc|\.pb\.h)$/i.test(f.baseLower),
  },
  {
    id: "ignore.test",
    description: "Test file",
    reason: "test file",
    match: (f) =>
      hasSegment(f, "test", "tests", "__tests__", "spec", "specs", "e2e", "cypress", "testdata") ||
      /\.(test|spec)\.[a-z]+$/i.test(f.baseLower) ||
      /^test_.+\.py$/i.test(f.baseLower) ||
      /_test\.(py|go|rb|exs)$/i.test(f.baseLower) ||
      /(tests?|specs?)\.cs$/i.test(f.baseLower) ||
      /Test(s)?\.java$/.test(f.base) ||
      /\.(feature)$/i.test(f.ext),
  },
  {
    id: "ignore.docs",
    description: "Documentation",
    reason: "documentation",
    match: (f) =>
      // `.txt` is documentation except where it is a manifest: requirements.txt
      // and CMakeLists.txt are real configuration and must reach CONFIG_RULES.
      (extIn(f, ".md", ".mdx", ".rst", ".adoc") ||
        (f.ext === ".txt" && !/^(requirements|constraints)([.-].+)?\.txt$/i.test(f.baseLower) && f.baseLower !== "cmakelists.txt")) ||
      ["license", "license.md", "notice", "changelog", "authors", "codeowners", "contributing"].includes(f.baseLower),
  },
  {
    id: "ignore.empty",
    description: "Nothing to classify",
    reason: "empty file",
    // A delete has no content by design and must never be ignored for it.
    match: (f) => f.op !== "delete" && f.hasContent && f.content.trim() === "",
  },
];

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

export const DATABASE_RULES: Rule[] = [
  {
    id: "db.migration_path",
    description: "Sits in a migrations folder",
    match: (f) =>
      hasSegment(f, "migrations", "migrate", "changelogs") ||
      /(^|\/)db\/migrate\//.test(f.lower) ||
      /(^|\/)alembic\/versions\//.test(f.lower) ||
      /(^|\/)drizzle\//.test(f.lower) ||
      /(^|\/)docs\/db\//.test(f.lower),
  },
  {
    id: "db.flyway",
    description: "Flyway versioned or repeatable script",
    match: (f) => f.ext === ".sql" && /^[vur]\d*(\.\d+)*__.+\.sql$/i.test(f.baseLower),
  },
  {
    id: "db.liquibase",
    description: "Liquibase changelog",
    match: (f) =>
      /^(db\.)?changelog([-.].+)?\.(xml|ya?ml|json|sql)$/i.test(f.baseLower) ||
      (f.hasContent && /<databaseChangeLog|databaseChangeLog:/i.test(f.content)),
  },
  {
    id: "db.prisma_schema",
    description: "Prisma schema",
    match: (f) => f.baseLower === "schema.prisma" || f.ext === ".prisma",
  },
  {
    id: "db.drizzle_schema",
    description: "Drizzle table definition",
    match: (f) => f.hasContent && /\b(pgTable|mysqlTable|sqliteTable)\s*\(/.test(f.content),
  },
  {
    id: "db.ef_core",
    description: "Entity Framework migration",
    match: (f) => f.hasContent && /\bmigrationBuilder\.|\bMigrationBuilder\b|\bDbContext\b.*OnModelCreating/i.test(f.content),
  },
  {
    id: "db.alembic",
    description: "Alembic migration operation",
    match: (f) =>
      f.hasContent &&
      (/from\s+alembic\s+import\s+op/.test(f.content) ||
        /\bop\.(create_table|drop_table|add_column|drop_column|alter_column|create_index|drop_index|rename_table|execute)\s*\(/.test(f.content)),
  },
  {
    id: "db.django_migration",
    description: "Django migration operations",
    match: (f) => f.hasContent && /\bmigrations\.(CreateModel|AddField|RemoveField|AlterField|DeleteModel|RunSQL)\b/.test(f.content),
  },
  {
    id: "db.typeorm",
    description: "TypeORM migration",
    match: (f) => f.hasContent && /implements\s+MigrationInterface|queryRunner\.(query|createTable|addColumn|dropTable)\s*\(/.test(f.content),
  },
  {
    id: "db.knex",
    description: "Knex schema migration",
    match: (f) => f.hasContent && /knex\.schema\.(createTable|table|alterTable|dropTable|dropTableIfExists)\s*\(/.test(f.content),
  },
  {
    id: "db.sequelize",
    description: "Sequelize queryInterface migration",
    match: (f) => f.hasContent && /queryInterface\.(createTable|addColumn|removeColumn|changeColumn|dropTable|addIndex)\s*\(/.test(f.content),
  },
  {
    id: "db.ddl_sql",
    description: "SQL that creates, alters or drops a table or index",
    match: (f) => f.ext === ".sql" && f.hasContent && SQL_TABLE_DDL.test(f.content),
  },
];

/** Rules whose match means "this file IS a schema change", used to keep migrations out of behavior. */
export const DATABASE_MIGRATION_RULE_IDS: ReadonlySet<string> = new Set(
  DATABASE_RULES.map((r) => r.id),
);

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

export const API_RULES: Rule[] = [
  {
    id: "api.openapi",
    description: "OpenAPI or Swagger description",
    match: (f) =>
      (extIn(f, ".yaml", ".yml", ".json") &&
        (/^(openapi|swagger)([-.].*)?\.(ya?ml|json)$/i.test(f.baseLower) ||
          (f.hasContent && /^\s*["']?(openapi|swagger)["']?\s*:\s*["']?\d/im.test(f.content)))),
  },
  {
    id: "api.proto",
    description: "Protocol buffer service or message",
    match: (f) => f.ext === ".proto",
  },
  {
    id: "api.graphql",
    description: "GraphQL schema",
    match: (f) => extIn(f, ".graphql", ".gql"),
  },
  {
    id: "api.dotnet_controller",
    description: "ASP.NET controller or route attribute",
    match: (f) =>
      f.hasContent &&
      /\[ApiController\]|\[Route\s*\(|\[Http(Get|Post|Put|Delete|Patch|Head|Options)\b|:\s*(ControllerBase|ApiController)\b/.test(f.content),
  },
  {
    id: "api.dotnet_minimal",
    description: "ASP.NET minimal API endpoint",
    match: (f) => f.hasContent && /\.Map(Get|Post|Put|Delete|Patch|Group|Methods)\s*\(/.test(f.content),
  },
  {
    id: "api.spring",
    description: "Spring web controller or mapping",
    // `@Controller` ALONE is not enough. NestJS uses the same annotation name
    // and this rule is evaluated first, so a bare `@Controller` test attributes
    // every NestJS controller to Spring. Measured: it did.
    match: (f) =>
      f.hasContent &&
      (/@RestController\b|@(Request|Get|Post|Put|Delete|Patch)Mapping\b/.test(f.content) ||
        (/@Controller\b/.test(f.content) && /org\.springframework/.test(f.content))),
  },
  {
    id: "api.nestjs",
    description: "NestJS controller",
    match: (f) => f.hasContent && /@Controller\s*\(/.test(f.content),
  },
  {
    id: "api.express",
    description: "Express or Koa route registration",
    match: (f) =>
      f.hasContent &&
      (/express\.Router\s*\(/.test(f.content) ||
        // The lookbehind refuses a DECORATOR: `@app.get("/x")` is FastAPI, and
        // this rule is evaluated first, so without it every FastAPI route was
        // attributed to Express. Measured: it was.
        /(?<![@\w.])(router|app)\.(get|post|put|delete|patch|all)\s*\(\s*["'`]/.test(f.content)),
  },
  {
    id: "api.fastify",
    description: "Fastify route registration",
    match: (f) =>
      f.hasContent && /\bfastify\.(get|post|put|delete|patch|route)\s*\(|\bserver\.route\s*\(/.test(f.content),
  },
  {
    id: "api.fastapi",
    description: "FastAPI route decorator",
    match: (f) =>
      f.hasContent && /@(app|router|api)\.(get|post|put|delete|patch)\s*\(\s*["']/.test(f.content),
  },
  {
    id: "api.flask",
    description: "Flask route",
    match: (f) =>
      f.hasContent && (/@\w+\.route\s*\(\s*["']/.test(f.content) || /\badd_url_rule\s*\(/.test(f.content)),
  },
  {
    id: "api.django_urls",
    description: "Django URL configuration",
    match: (f) => f.baseLower === "urls.py" && f.hasContent && /\burlpatterns\b/.test(f.content),
  },
  {
    id: "api.nextjs_route",
    description: "Next.js route handler or API page",
    match: (f) =>
      /(^|\/)app\/.*\/route\.(ts|tsx|js|mjs|cjs)$/.test(f.lower) ||
      /(^|\/)pages\/api\//.test(f.lower),
  },
  {
    id: "api.folder",
    description: "Sits in an api or controllers folder",
    weak: true,
    match: (f) => hasSegment(f, "controllers", "endpoints", "resources") || f.segments.slice(0, -1).includes("api"),
  },
];

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

const UI_COMPONENT_EXT = [".tsx", ".jsx", ".vue", ".svelte", ".razor", ".cshtml", ".astro"];
const STYLE_EXT = [".css", ".scss", ".sass", ".less", ".styl"];

export const UI_RULES: Rule[] = [
  {
    id: "ui.component_file",
    description: "Component or view file",
    match: (f) => extIn(f, ...UI_COMPONENT_EXT) || /\.component\.(ts|js|html)$/i.test(f.baseLower),
  },
  {
    id: "ui.template_html",
    description: "HTML template",
    match: (f) => extIn(f, ".html", ".htm", ".hbs", ".ejs", ".pug", ".jinja", ".jinja2", ".twig", ".erb"),
  },
  {
    id: "ui.styles",
    description: "Stylesheet",
    match: (f) => extIn(f, ...STYLE_EXT),
  },
  {
    id: "ui.style_config",
    description: "Design token or styling configuration",
    match: (f) =>
      f.baseLower === "components.json" || /^(tailwind\.config|theme|tokens)\b/i.test(f.baseLower),
  },
];

/** Files whose only possible contribution is styling: never counted as behavior. */
export const STYLE_ONLY_EXT: ReadonlySet<string> = new Set(STYLE_EXT);

// ---------------------------------------------------------------------------
// Reports and queries
// ---------------------------------------------------------------------------

export const QUERY_RULES: Rule[] = [
  {
    id: "query.view_proc_func",
    description: "SQL that creates or alters a view, procedure or function",
    match: (f) => f.ext === ".sql" && f.hasContent && SQL_READ_DDL.test(f.content),
  },
  {
    id: "query.dbt_model",
    description: "dbt model",
    match: (f) =>
      (f.ext === ".sql" && hasSegment(f, "models")) ||
      f.baseLower === "dbt_project.yml" ||
      (f.ext === ".sql" && f.hasContent && /\{\{\s*(ref|config|source)\s*\(/.test(f.content)),
  },
  {
    id: "query.select_sql",
    description: "SQL that only reads",
    match: (f) => f.ext === ".sql" && f.hasContent && SQL_SELECT.test(f.content) && !SQL_TABLE_DDL.test(f.content),
  },
  {
    id: "query.rdl",
    description: "Reporting Services report definition",
    match: (f) => extIn(f, ".rdl", ".rdlc", ".rpt"),
  },
  {
    id: "query.report_folder",
    description: "Sits in a reports or queries folder",
    weak: true,
    match: (f) => hasSegment(f, "reports", "queries", "reporting"),
  },
];

// ---------------------------------------------------------------------------
// Integrations and messages
// ---------------------------------------------------------------------------

export const INTEGRATION_RULES: Rule[] = [
  {
    id: "integration.avro",
    description: "Avro schema",
    match: (f) => extIn(f, ".avsc", ".avdl"),
  },
  { id: "integration.xsd", description: "XML schema", match: (f) => f.ext === ".xsd" },
  { id: "integration.wsdl", description: "WSDL service description", match: (f) => f.ext === ".wsdl" },
  {
    id: "integration.json_schema",
    description: "JSON Schema document",
    match: (f) =>
      /\.schema\.json$/i.test(f.baseLower) ||
      (f.ext === ".json" && f.hasContent && /"\$schema"\s*:/.test(f.content) && /"(properties|definitions|\$defs)"\s*:/.test(f.content)),
  },
  {
    id: "integration.messaging_api",
    description: "Publishes or consumes a broker message",
    weak: true,
    match: (f) =>
      f.hasContent &&
      // `@KafkaListener` is OUTSIDE the \b group on purpose: `@` is not a word
      // character, so `\b@` never matches and the annotation was unreachable.
      (/@KafkaListener\b/.test(f.content) ||
        /\b(KafkaProducer|KafkaTemplate|ServiceBusSender|ServiceBusProcessor|EventHubProducerClient|basicPublish|amqp|SendMessageCommand|PublishCommand|sns\.publish|sqs\.sendMessage|publishMessage|SubscriberClient)\b/.test(
          f.content,
        )),
  },
  {
    id: "integration.folder",
    description: "Sits in an events, messages, contracts, integrations or webhooks folder",
    weak: true,
    match: (f) => hasSegment(f, "events", "messages", "contracts", "integrations", "webhooks"),
  },
];

// ---------------------------------------------------------------------------
// Configuration and infrastructure
// ---------------------------------------------------------------------------

/**
 * A real environment file, as opposed to a committed template. Its VALUES are
 * never read: `prepareFile` blanks the content before any rule sees it.
 */
export const REAL_ENV_FILE = /^\.env(\.(local|development|dev|staging|stage|test|production|prod))?$/i;

export const CONFIG_RULES: Rule[] = [
  {
    id: "config.dotnet_appsettings",
    description: "ASP.NET application settings",
    match: (f) => /^appsettings([.-].+)?\.json$/i.test(f.baseLower),
  },
  {
    id: "config.spring",
    description: "Spring application configuration",
    match: (f) => /^application([.-].+)?\.(ya?ml|properties)$/i.test(f.baseLower) || /^bootstrap([.-].+)?\.(ya?ml|properties)$/i.test(f.baseLower),
  },
  {
    id: "config.env",
    description: "Environment variable file",
    match: (f) => isEnvTemplate(f.baseLower) || REAL_ENV_FILE.test(f.baseLower),
  },
  {
    id: "config.terraform",
    description: "Terraform configuration",
    match: (f) => extIn(f, ".tf", ".tfvars") || f.baseLower === "terragrunt.hcl",
  },
  { id: "config.bicep", description: "Bicep template", match: (f) => extIn(f, ".bicep", ".bicepparam") },
  {
    id: "config.arm",
    description: "Azure Resource Manager template",
    weak: true,
    match: (f) => /^azuredeploy([.-].+)?\.json$/i.test(f.baseLower),
  },
  {
    id: "config.docker",
    description: "Container image definition",
    match: (f) => /^dockerfile([.-].+)?$/i.test(f.baseLower) || f.ext === ".dockerfile" || f.baseLower === ".dockerignore",
  },
  {
    id: "config.compose",
    description: "Compose file",
    match: (f) => /^(docker-)?compose([.-].+)?\.ya?ml$/i.test(f.baseLower),
  },
  {
    id: "config.helm",
    description: "Helm chart",
    match: (f) => f.baseLower === "chart.yaml" || /^values([.-].+)?\.ya?ml$/i.test(f.baseLower),
  },
  {
    id: "config.kubernetes",
    description: "Kubernetes manifest",
    weak: true,
    match: (f) =>
      extIn(f, ".yaml", ".yml") && f.hasContent && /^\s*apiVersion\s*:/m.test(f.content) && /^\s*kind\s*:/m.test(f.content),
  },
  { id: "config.vercel", description: "Vercel project configuration", match: (f) => f.baseLower === "vercel.json" },
  {
    id: "config.ci",
    description: "Continuous integration pipeline",
    match: (f) =>
      /(^|\/)\.github\/workflows\//.test(f.lower) ||
      /(^|\/)\.circleci\//.test(f.lower) ||
      [".gitlab-ci.yml", "jenkinsfile", "bitbucket-pipelines.yml", ".travis.yml", "buildspec.yml", "cloudbuild.yaml"].includes(f.baseLower) ||
      /^azure-pipelines([.-].+)?\.ya?ml$/i.test(f.baseLower),
  },
  {
    id: "config.manifest",
    description: "Dependency or project manifest",
    match: (f) =>
      [
        "package.json",
        "pnpm-workspace.yaml",
        "pyproject.toml",
        "pipfile",
        "setup.py",
        "setup.cfg",
        "pom.xml",
        "build.gradle",
        "build.gradle.kts",
        "settings.gradle",
        "settings.gradle.kts",
        "gemfile",
        "go.mod",
        "cargo.toml",
        "composer.json",
        "directory.packages.props",
        "directory.build.props",
      ].includes(f.baseLower) ||
      /^requirements([.-].+)?\.txt$/i.test(f.baseLower) ||
      extIn(f, ".csproj", ".fsproj", ".vbproj", ".sln", ".nuspec"),
  },
  {
    id: "config.platform",
    description: "Hosting or platform configuration",
    weak: true,
    match: (f) =>
      ["serverless.yml", "serverless.yaml", "netlify.toml", "render.yaml", "fly.toml", "app.yaml", "template.yaml", "procfile", "railway.json"].includes(
        f.baseLower,
      ),
  },
  {
    id: "config.script",
    description: "Operational script",
    weak: true,
    match: (f) => extIn(f, ".sh", ".bash", ".zsh", ".ps1", ".bat", ".cmd"),
  },
];

// ---------------------------------------------------------------------------
// Business behavior — evaluated LAST
// ---------------------------------------------------------------------------

/** Extensions that make a file hand-written program source. */
export const SOURCE_EXT: ReadonlySet<string> = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts",
  ".cs", ".fs", ".vb",
  ".java", ".kt", ".kts", ".scala", ".groovy",
  ".py", ".rb", ".php", ".go", ".rs", ".swift", ".dart",
  ".ex", ".exs", ".erl", ".clj", ".cljs",
  ".c", ".cc", ".cpp", ".cxx", ".h", ".hpp", ".m", ".mm",
  ".vue", ".svelte", ".astro",
]);

export const BEHAVIOR_RULE: Rule = {
  id: "behavior.source",
  description: "Hand-written program source that is not a test, document, lockfile or styling-only file",
  // The database exclusion is applied by the classifier, which knows whether a
  // migration rule fired: a migration is a schema change, and counting it as
  // business behavior too would inflate the headline number a reviewer reads.
  match: (f) => SOURCE_EXT.has(f.ext) && !STYLE_ONLY_EXT.has(f.ext),
};

/**
 * `.m` in an M repository (M-1): an M routine, not C-family source. The
 * stack decides, because the extension alone cannot: elsewhere `.m` stays
 * Objective-C source under BEHAVIOR_RULE.
 */
export const M_BEHAVIOR_RULE: Rule = {
  id: "behavior.m_routine",
  description: "An M (MUMPS) routine in an M repository",
  match: (f) => f.ext === ".m" && f.stack?.language === "m",
};

/** The behavior rule that applies to a file: the M one in an M repository, else the general one. */
export function behaviorRuleFor(f: RuleFile): Rule {
  return M_BEHAVIOR_RULE.match(f) ? M_BEHAVIOR_RULE : BEHAVIOR_RULE;
}

/** Every kind's rules, in the canonical evaluation order. */
export const RULES_BY_KIND: ReadonlyArray<{ kind: ChangePreviewKindName; rules: Rule[] }> = [
  { kind: "database", rules: DATABASE_RULES },
  { kind: "api", rules: API_RULES },
  { kind: "ui", rules: UI_RULES },
  { kind: "query", rules: QUERY_RULES },
  { kind: "integration", rules: INTEGRATION_RULES },
  { kind: "config", rules: CONFIG_RULES },
];
