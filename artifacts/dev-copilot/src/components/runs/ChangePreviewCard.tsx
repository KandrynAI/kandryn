import { useState } from "react";
import { ChevronDown, ChevronRight, Layers, Loader2 } from "lucide-react";
import type { RunSuggestion } from "@/services/api";
import {
  CARD_SUBTITLE,
  CARD_TITLE,
  NOT_APPLIED_NOTE,
  OTHER_FILES_LABEL,
  PARTIAL_NOTE,
  PREPARING_NOTE,
  previewCardState,
  suggestionApplied,
} from "@/lib/changePreview";
import { ScreensDetail, type ScreensProfile } from "./ScreensDetail";
import { BehaviorDetail } from "./BehaviorDetail";
import { hasLikelyConcern } from "@/lib/behaviorTable";

/** What the Screens area needs beyond the suggestion: whose run it is, and the style profile. */
export interface ScreensContext {
  runId: number;
  isOwner: boolean;
  profile: ScreensProfile | null;
  onChanged: () => void;
  /** Where a workspace admin sets up the UI style profile; null for everyone else. */
  setupHref?: string | null;
  /** Whether the run's work item has acceptance criteria; null when not known. */
  hasAcceptanceCriteria?: boolean | null;
  /** Whether the run's work item came from Jira (0057). */
  jiraItem?: boolean;
  /** B2: false while the UI style profile request is in flight. */
  profileLoaded?: boolean;
  /** A4: whether the run has been committed. */
  committed?: boolean;
  /**
   * M-3c: on an M run the screen mockup and the behavior table are not
   * available; this is the server's sentence, shown in place of their
   * request and Try again buttons. Null on every other run.
   */
  mUnavailable?: string | null;
}

/**
 * The Change preview card (PV-1).
 *
 * Says which kinds of change the selected suggestion contains, and which files
 * are in each. Nothing more: the detailed previews land in PV-2 to PV-6 and
 * fill the `detail` slot this PR leaves null.
 *
 * Markup, state and keyboard behaviour only — every decision (which state to
 * show, the labels, the order, the counts) lives in `lib/changePreview.ts`,
 * because a `.tsx` cannot be tested by the dev-copilot runner.
 *
 * Existing tokens only. A caution is AMBER, as everywhere else on this page;
 * there is no red here, and status always carries its own word so it does not
 * depend on colour.
 */
export function ChangePreviewCard({
  suggestion,
  screens,
  pinHeader = false,
}: {
  suggestion: RunSuggestion | null;
  /** When given, the Screens row also shows style changes and the screen mockup. */
  screens?: ScreensContext;
  /**
   * In the right-hand column the card scrolls inside its own column; this
   * keeps the "Change preview" header in view while it does.
   */
  pinHeader?: boolean;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const state = previewCardState(suggestion);

  if (state.kind === "hidden") return null;

  return (
    <div style={{ border: "1px solid var(--c-border)", borderRadius: 6, background: "var(--c-surface)" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "10px 14px",
          borderBottom: "1px solid var(--c-border)",
          ...(pinHeader
            ? { position: "sticky" as const, top: 0, zIndex: 1, background: "var(--c-surface)", borderRadius: "6px 6px 0 0" }
            : null),
        }}
      >
        <Layers size={13} style={{ color: "var(--c-blue)", flexShrink: 0 }} />
        <span style={{ fontSize: "var(--fs-lg)", fontWeight: 600 }}>{CARD_TITLE}</span>
      </div>

      {state.kind === "preparing" && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "12px 14px",
            fontSize: "var(--fs-sm)",
            color: "var(--c-ink-3)",
          }}
        >
          <Loader2 size={13} className="animate-spin" style={{ color: "var(--c-blue)" }} />
          {PREPARING_NOTE}
        </div>
      )}

      {state.kind === "failed" && (
        <div style={{ padding: "12px 14px", fontSize: "var(--fs-sm)", color: "var(--c-amber)", lineHeight: 1.5 }}>
          {state.message}
        </div>
      )}

      {state.kind === "list" && (
        <div style={{ padding: "10px 14px 12px" }}>
          {state.notApplied && (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-amber)", marginBottom: 8, lineHeight: 1.5 }}>
              {NOT_APPLIED_NOTE}
            </div>
          )}

          <div style={{ fontSize: "var(--fs-xs)", color: "var(--c-ink-4)", marginBottom: 8 }}>{CARD_SUBTITLE}</div>

          {state.incomplete && (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--c-amber)", marginBottom: 8, lineHeight: 1.5 }}>
              {PARTIAL_NOTE}
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {state.rows.map((row) => {
              const isOpen = open[row.kind] ?? false;
              return (
                <div key={row.kind}>
                  <button
                    type="button"
                    onClick={() => setOpen((o) => ({ ...o, [row.kind]: !isOpen }))}
                    aria-expanded={isOpen}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      width: "100%",
                      background: "none",
                      border: "none",
                      padding: "5px 0",
                      cursor: "pointer",
                      textAlign: "left",
                      fontSize: "var(--fs-sm)",
                    }}
                  >
                    {isOpen ? (
                      <ChevronDown size={13} style={{ color: "var(--c-ink-4)", flexShrink: 0 }} />
                    ) : (
                      <ChevronRight size={13} style={{ color: "var(--c-ink-4)", flexShrink: 0 }} />
                    )}
                    <span style={{ flex: 1, minWidth: 0, color: "var(--c-ink)", fontWeight: 600 }}>{row.label}</span>
                    <span style={{ color: "var(--c-ink-4)", fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", whiteSpace: "nowrap", flexShrink: 0 }}>
                      {row.countLabel}
                    </span>
                  </button>

                  {isOpen && (
                    <ul style={{ listStyle: "none", margin: "2px 0 6px", padding: "0 0 0 19px" }}>
                      {row.files.map((f) => (
                        <li
                          key={`${f.path}:${f.rule}`}
                          style={{
                            display: "flex",
                            gap: 8,
                            alignItems: "baseline",
                            padding: "2px 0",
                            fontSize: "var(--fs-xs)",
                            lineHeight: 1.5,
                          }}
                        >
                          <span
                            title={f.path}
                            style={{
                              fontFamily: "var(--mono)",
                              color: "var(--c-ink-2)",
                              wordBreak: "break-all",
                              minWidth: 0,
                            }}
                          >
                            {f.path}
                          </span>
                          <span style={{ color: "var(--c-ink-4)", flexShrink: 0 }}>{f.opLabel}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {isOpen && (row.kind === "ui" || row.kind === "behavior") && screens?.mUnavailable && (
                    <p data-testid="m-preview-unavailable" style={{ fontSize: "var(--fs-sm)", color: "var(--c-ink-3)", margin: "6px 0 0" }}>{screens.mUnavailable}</p>
                  )}

                  {isOpen && row.kind === "ui" && screens && !screens.mUnavailable && suggestion && (
                    <ScreensDetail
                      runId={screens.runId}
                      suggestionId={suggestion.id}
                      uiFiles={row.files.map((f) => ({ path: f.path, op: f.op, rule: f.rule }))}
                      detail={row.detail}
                      isOwner={screens.isOwner}
                      profile={screens.profile}
                      onChanged={screens.onChanged}
                      applied={suggestionApplied(suggestion)}
                      setupHref={screens.setupHref ?? null}
                      profileLoaded={screens.profileLoaded ?? true}
                      behaviorLikely={hasLikelyConcern(suggestion.preview)}
                    />
                  )}

                  {isOpen && row.kind === "behavior" && screens && !screens.mUnavailable && suggestion && (
                    <BehaviorDetail
                      runId={screens.runId}
                      suggestionId={suggestion.id}
                      behaviorFiles={row.files.map((f) => ({ path: f.path, op: f.op, rule: f.rule }))}
                      detail={row.detail}
                      isOwner={screens.isOwner}
                      onChanged={screens.onChanged}
                      applied={suggestionApplied(suggestion)}
                      hasAcceptanceCriteria={screens.hasAcceptanceCriteria ?? null}
                      jiraItem={screens.jiraItem ?? false}
                      committed={screens.committed ?? false}
                    />
                  )}
                </div>
              );
            })}

            {state.otherFiles.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setOpen((o) => ({ ...o, __other: !(o.__other ?? false) }))}
                  aria-expanded={open.__other ?? false}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    width: "100%",
                    background: "none",
                    border: "none",
                    padding: "5px 0",
                    cursor: "pointer",
                    textAlign: "left",
                    fontSize: "var(--fs-sm)",
                  }}
                >
                  {(open.__other ?? false) ? (
                    <ChevronDown size={13} style={{ color: "var(--c-ink-4)", flexShrink: 0 }} />
                  ) : (
                    <ChevronRight size={13} style={{ color: "var(--c-ink-4)", flexShrink: 0 }} />
                  )}
                  <span style={{ flex: 1, minWidth: 0, color: "var(--c-ink-3)", fontWeight: 600 }}>{OTHER_FILES_LABEL}</span>
                  <span style={{ color: "var(--c-ink-4)", fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", whiteSpace: "nowrap", flexShrink: 0 }}>
                    {state.otherFiles.length === 1 ? "1 file" : `${state.otherFiles.length} files`}
                  </span>
                </button>
                {(open.__other ?? false) && (
                  <ul style={{ listStyle: "none", margin: "2px 0 6px", padding: "0 0 0 19px" }}>
                    {state.otherFiles.map((p) => (
                      <li
                        key={p}
                        title={p}
                        style={{
                          padding: "2px 0",
                          fontSize: "var(--fs-xs)",
                          fontFamily: "var(--mono)",
                          color: "var(--c-ink-2)",
                          lineHeight: 1.5,
                          wordBreak: "break-all",
                        }}
                      >
                        {p}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
