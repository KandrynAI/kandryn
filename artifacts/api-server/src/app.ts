import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
// Use the named export: pino-http ships ESM-style types (`export default` +
// `export { PinoHttp as pinoHttp }`) on a CJS package, so the default import is
// not callable under nodenext resolution. The named export is callable in both
// bundler and nodenext modes (and the runtime sets module.exports.pinoHttp).
import { pinoHttp } from "pino-http";
import { clerkMiddleware } from "@clerk/express";
import {
  CLERK_PROXY_PATH,
  clerkProxyMiddleware,
} from "./middlewares/clerkProxyMiddleware.js";
import router from "./routes/index.js";
import { logger } from "./lib/logger.js";
import { CredentialEncryptionUnavailable } from "./services/configCrypto.js";
import { describeFailure } from "./services/failureCopy.js";
import { errorResponse } from "./services/errorResponse.js";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

// Clerk proxy must be mounted BEFORE body parsers (streams raw bytes)
app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());

// Cross-origin browser access is limited to the marketing site + app origins and
// local dev. Requests with no Origin header (server-to-server: Vercel cron, the
// Graphify callback; same-origin app navigation; curl) are always allowed — CORS
// only governs cross-origin browser reads. Configurable via CORS_ALLOWED_ORIGINS
// (comma-separated) so preview deploys can be added without a code change.
const DEFAULT_ALLOWED_ORIGINS = [
  "https://app.kandryn.com",
  "https://kandryn.com",
  "http://localhost:5173",
  "http://localhost:3000",
];
const ALLOWED_ORIGINS = process.env.CORS_ALLOWED_ORIGINS
  ? process.env.CORS_ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean)
  : DEFAULT_ALLOWED_ORIGINS;
app.use(
  cors({
    credentials: true,
    origin(origin, cb) {
      if (!origin || ALLOWED_ORIGINS.includes(origin)) return cb(null, true);
      cb(null, false);
    },
  }),
);
// 10mb so a repository's Graphify graph.json (can be a few MB) fits.
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

// The publishable key encodes its own Frontend API host, so it is the single
// source of truth. Deriving it from the request host instead (the previous
// behaviour) breaks whenever the app's host and the Clerk domain differ — on
// app.kandryn.com it produced clerk.app.kandryn.com, which does not exist.
app.use(clerkMiddleware());

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------
// TODO(serverless): The AI suggestion route (POST /api/tasks/:taskId/suggestions)
// is the most expensive endpoint — it fans out to Claude + OpenAI and then runs
// a synthesis call. It was previously protected by an in-memory express-rate-limit
// (20 req/min). That limiter is ineffective on Vercel: each serverless invocation
// gets fresh memory and many instances run concurrently, so per-process counters
// never accumulate. It has been removed for the migration. For now the endpoint is
// guarded only by Clerk auth (requireAuth). Before any heavy usage, add a
// serverless-safe limiter — e.g. a Supabase-backed per-user/time-window counter
// table checked at the top of the handler.

app.use("/api", router);

// ---------------------------------------------------------------------------
// Error handler — must be last and have 4 params for Express to recognise it
// ---------------------------------------------------------------------------
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  // Drizzle/pg unique-constraint violation — never surface the raw SQL. Drizzle
  // wraps the pg error, so the SQLSTATE is on err.cause.code, not err.code.
  const pgCode =
    (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  const isDuplicate =
    pgCode === "23505" ||
    (err instanceof Error && err.message.includes("duplicate key value violates unique constraint"));
  if (isDuplicate) {
    logger.warn({ err, method: req.method, url: req.url }, "Unique constraint violation");
    res.status(409).json({ error: "A record with these details already exists." });
    return;
  }

  // A credential save with no encryption key. Every credential write goes
  // through encryptSecret, so this one branch covers each route that saves one.
  // Nothing was written; the value is not in the error.
  if (err instanceof CredentialEncryptionUnavailable) {
    logger.error({ method: req.method, url: req.url }, "Credential not stored: CONFIG_ENCRYPTION_KEY is unset or invalid");
    const failure = describeFailure("credentials_unprotected");
    res.status(503).json({ error: failure.sentence, failure });
    return;
  }

  // Anything else: never the error's own text. A fixed failureCopy sentence
  // and a reference go to the reader; the error goes to the log with the same
  // reference (services/errorResponse.ts).
  const out = errorResponse(err);
  const fields = { err, method: req.method, url: req.url, reference: out.reference };
  if (out.level === "error") logger.error(fields, "Unhandled error");
  else logger.warn(fields, "Request error");

  res.status(out.status).json(out.body);
});

export default app;
