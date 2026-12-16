import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { ChevronLeft, ChevronRight, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ApiError, drawScreenMockup } from "@/services/api";
import type { FrameTokens } from "@/lib/screenFrame";
import { LARGE_VIEW_DIALOG_CONTENT, SCROLLING_DIALOG_BODY } from "@/lib/dialogLayout";
import { SIDE_BY_SIDE_GAP } from "@/lib/screenFrame";
import {
  AFTER_LABEL,
  ASSUMPTIONS_LABEL,
  BEFORE_LABEL,
  COST_NOTE,
  DRAW_AGAIN_BUTTON,
  DRAW_BUTTON,
  DRAWING_NOTE,
  EXPECTED_LABEL,
  FROM_CHANGE_LABEL,
  GUESSED_HEADING,
  ILLUSTRATION_NOTE,
  MOCKUP_TITLE,
  NOT_OWNER_NOTE,
  NOT_REQUESTED_NOTE,
  OPEN_LARGER,
  OUTDATED_NOTE,
  PROFILE_SETUP_LINK,
  SAMPLE_DATA_LABEL,
  STYLE_CHANGES_TITLE,
  STYLE_FILE_FAILED,
  STYLE_FILE_TRUNCATED,
  STYLE_FILES_TRUNCATED,
  TOKEN_REPLACED_NOTE,
  TRY_AGAIN_BUTTON,
  UNREADABLE_LABEL,
  ADDED_VALUE,
  DEFAULT_SIDE,
  FLIP_HINT,
  NEXT_SCREEN,
  PREVIOUS_SCREEN,
  SIDE_BY_SIDE_LABEL,
  SIDE_GROUP_LABEL,
  SWITCH_MODE_LABEL,
  VIEW_MODE_GROUP_LABEL,
  behaviorConflictNote,
  effectiveMode,
  drawnAtLabel,
  frameTokens,
  mockupBlockState,
  neutralStylingNote,
  noKeyMessageFrom,
  profileSetupHref,
  screenLayout,
  screenPager,
  showSideSwitch,
  sideBySideOffered,
  sideForKey,
  staleProfileLabel,
  styleChangesView,
  visibleSide,
  type LargeViewMode,
  type ContrastView,
  type ScreenSide,
  type ScreenView,
  type StyleRowView,
} from "@/lib/screenMockup";
import type { ChangePreviewFile } from "../../../../../shared/types/changePreview";
import { ScreenFrame } from "./ScreenFrame";

/**
 * The Screens area's detail, under its file list: style changes first, then
 * the screen mockup block. Every decision is in `lib/screenMockup.ts`; this
 * file is markup, focus and the one request.
 *
 * Existing tokens only. Cautions are AMBER; there is no red here.
 */

export interface ScreensProfile {
  status: string;
  stale: boolean;
  /** B6: a profile an admin turned off draws with neutral styling. */
  enabled: boolean;
  tokens: FrameTokens | null;
}

const small = { fontSize: "var(--fs-xs)", lineHeight: 1.5 } as const;
const muted = { ...small, color: "var(--c-ink-4)" } as const;
const amber = { fontSize: "var(--fs-sm)", color: "var(--c-amber)", lineHeight: 1.5 } as const;
const chip = {
  fontSize: "var(--fs-xs)",
  padding: "1px 6px",
  borderRadius: 4,
  border: "1px solid var(--c-border)",
  color: "var(--c-ink-3)",
  background: "var(--c-raised)",
  whiteSpace: "nowrap" as const,
};

function Swatch({ color }: { color: string | null }) {
  if (!color) return null;
  return (
    <span
      aria-hidden
      style={{
        display: "inline-block",
        width: 10,
        height: 10,
        borderRadius: 2,
        border: "1px solid var(--c-border)",
        background: color,
        marginRight: 4,
        verticalAlign: "middle",
        flexShrink: 0,
      }}
    />
  );
}

function Value({ raw, resolved, swatch }: { raw: string | null; resolved: string | null; swatch: string | null }) {
  if (raw === null) return <span style={muted}>{ADDED_VALUE}</span>;
  return (
    <span style={{ fontFamily: "var(--mono)", wordBreak: "break-all" }}>
      <Swatch color={swatch} />
      {raw}
      {resolved && resolved !== raw && <span style={{ color: "var(--c-ink-4)" }}> = {resolved}</span>}
    </span>
  );
}

function Contrast({ before, after }: { before: ContrastView | null; after: ContrastView | null }) {
  if (!before && !after) return null;
  const part = (c: ContrastView | null) =>
    c ? (
      <span style={{ color: c.label === "below AA" ? "var(--c-amber)" : "var(--c-ink-3)" }}>
        {c.text} {c.label}
      </span>
    ) : (
      <span style={{ color: "var(--c-ink-4)" }}>not measured</span>
    );
  return (
    <div style={{ ...small, color: "var(--c-ink-3)" }}>
      Contrast: {part(before)} to {part(after)}
    </div>
  );
}

function StyleRow({ row }: { row: StyleRowView }) {
  return (
    <tr style={{ borderTop: "1px solid var(--c-border)", verticalAlign: "top" }}>
      <td style={{ padding: "4px 6px 4px 0", fontFamily: "var(--mono)", wordBreak: "break-all" }}>{row.selector}</td>
      <td style={{ padding: "4px 6px", fontFamily: "var(--mono)" }}>{row.property}</td>
      <td style={{ padding: "4px 6px" }}>
        <Value raw={row.before} resolved={row.beforeResolved} swatch={row.beforeSwatch} />
      </td>
      <td style={{ padding: "4px 0 4px 6px" }}>
        <Value raw={row.after} resolved={row.afterResolved} swatch={row.afterSwatch} />
        <Contrast before={row.contrastBefore} after={row.contrastAfter} />
      </td>
    </tr>
  );
}

function StyleChangesSection({ detail, applied }: { detail: unknown; applied: boolean }) {
  const view = styleChangesView(detail, applied);
  if (!view) return null;
  return (
    <section aria-label={STYLE_CHANGES_TITLE} style={{ margin: "8px 0 4px 19px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
        <span style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--c-ink)" }}>{STYLE_CHANGES_TITLE}</span>
        <span style={chip}>{FROM_CHANGE_LABEL}</span>
      </div>
      {view.tokenReplaced && <div style={{ ...amber, marginBottom: 4 }}>{TOKEN_REPLACED_NOTE}</div>}
      {view.files.map((f) => (
        <div key={f.path} style={{ marginBottom: 8 }}>
          <div style={{ ...small, fontFamily: "var(--mono)", color: "var(--c-ink-2)", wordBreak: "break-all" }}>{f.path}</div>
          {f.failed ? (
            <div style={amber}>{STYLE_FILE_FAILED}</div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", ...small }}>
              <thead>
                <tr style={{ textAlign: "left", color: "var(--c-ink-4)" }}>
                  <th scope="col" style={{ fontWeight: 500, padding: "2px 6px 2px 0" }}>Selector</th>
                  <th scope="col" style={{ fontWeight: 500, padding: "2px 6px" }}>Property</th>
                  <th scope="col" style={{ fontWeight: 500, padding: "2px 6px" }}>{BEFORE_LABEL}</th>
                  <th scope="col" style={{ fontWeight: 500, padding: "2px 0 2px 6px" }}>{AFTER_LABEL}</th>
                </tr>
              </thead>
              <tbody>
                {f.rows.map((r) => (
                  <StyleRow key={`${r.selector}\u0000${r.property}`} row={r} />
                ))}
              </tbody>
            </table>
          )}
          {f.truncated && <div style={muted}>{STYLE_FILE_TRUNCATED}</div>}
        </div>
      ))}
      {view.truncated && <div style={muted}>{STYLE_FILES_TRUNCATED}</div>}
    </section>
  );
}

/**
 * The Expected and Sample data labels, with the sentence that this is an
 * illustration. With a screen, its state (New screen, Changed, Removed) leads,
 * so the thumbnail and the large view say the same thing.
 */
function Labels({ note = true, screen = null }: { note?: boolean; screen?: ScreenView | null }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, margin: "4px 0 6px" }}>
      {screen && <span style={{ ...chip, color: "var(--c-ink)", fontWeight: 600 }}>{screen.stateLabel}</span>}
      <span style={chip}>{EXPECTED_LABEL}</span>
      <span style={chip}>{SAMPLE_DATA_LABEL}</span>
      {note && <span style={{ ...small, color: "var(--c-ink-3)" }}>{ILLUSTRATION_NOTE}</span>}
    </div>
  );
}

/** Why the drawing looks generic, from our own code, with the setup link for an admin. */
function NeutralStylingLine({ note, setupHref }: { note: string | null; setupHref: string | null }) {
  if (!note) return null;
  return (
    <div style={{ ...muted, marginTop: 4 }}>
      {note}
      {setupHref && (
        <>
          {" "}
          <Link href={setupHref} style={{ color: "var(--c-blue)" }}>
            {PROFILE_SETUP_LINK}
          </Link>
        </>
      )}
    </div>
  );
}

function ScreenLists({ screen, guessed }: { screen: ScreenView; guessed: boolean }) {
  if (screen.assumptions.length === 0 && screen.unreadable.length === 0) return null;
  return (
    <div style={{ marginTop: 6 }}>
      {guessed && <div style={{ ...amber, fontWeight: 600 }}>{GUESSED_HEADING}</div>}
      {screen.assumptions.length > 0 && (
        <>
          <div style={{ ...small, color: "var(--c-ink-3)", fontWeight: 600 }}>{ASSUMPTIONS_LABEL}</div>
          <ul style={{ margin: "2px 0 4px", paddingLeft: 18, ...small, color: "var(--c-ink-2)" }}>
            {screen.assumptions.map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
        </>
      )}
      {screen.unreadable.length > 0 && (
        <>
          <div style={{ ...small, color: "var(--c-ink-3)", fontWeight: 600 }}>{UNREADABLE_LABEL}</div>
          <ul style={{ margin: "2px 0 4px", paddingLeft: 18, ...small, color: "var(--c-ink-2)" }}>
            {screen.unreadable.map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** A real two-button group; the pressed one is announced. */
function TwoButtons<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Array<{ value: T; text: string }>;
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} style={{ display: "inline-flex", gap: 4 }}>
      {options.map((o) => (
        <Button
          key={o.value}
          type="button"
          size="sm"
          variant={value === o.value ? "secondary" : "outline"}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
        >
          {o.text}
        </Button>
      ))}
    </div>
  );
}

const SIDE_OPTIONS: Array<{ value: ScreenSide; text: string }> = [
  { value: "before", text: BEFORE_LABEL },
  { value: "after", text: AFTER_LABEL },
];
const MODE_OPTIONS: Array<{ value: LargeViewMode; text: string }> = [
  { value: "switch", text: SWITCH_MODE_LABEL },
  { value: "side_by_side", text: SIDE_BY_SIDE_LABEL },
];

/** "1 of 3" with previous and next, or nothing for a single screen. */
function Pager({ count, index, onChange }: { count: number; index: number; onChange: (i: number) => void }) {
  const pager = screenPager(count, index);
  if (!pager.label) return null;
  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
      <Button type="button" size="sm" variant="ghost" aria-label={PREVIOUS_SCREEN} disabled={!pager.canPrevious} onClick={() => onChange(pager.index - 1)}>
        <ChevronLeft size={14} />
      </Button>
      <span style={{ ...small, color: "var(--c-ink-3)" }} aria-live="polite">
        {pager.label}
      </span>
      <Button type="button" size="sm" variant="ghost" aria-label={NEXT_SCREEN} disabled={!pager.canNext} onClick={() => onChange(pager.index + 1)}>
        <ChevronRight size={14} />
      </Button>
    </div>
  );
}

function frameLabel(screen: ScreenView, side: ScreenSide): string {
  return `Illustration of ${screen.caption}, ${side} the change`;
}

/** The width of an element on OUR page, kept current. Never the framed document. */
function useElementWidth(): [(el: HTMLDivElement | null) => void, number | null] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [useCallback((node: HTMLDivElement | null) => setEl(node), []), width];
}

/** The large view's frames: one at a time (Switch), or both side by side. */
function LargeFrames({
  screen,
  tokens,
  side,
  mode,
}: {
  screen: ScreenView;
  tokens: FrameTokens | null;
  side: ScreenSide;
  mode: LargeViewMode;
}) {
  if (mode === "side_by_side" && screen.beforeHtml !== null && screen.afterHtml !== null) {
    const half = (s: ScreenSide, html: string) => (
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ ...small, color: "var(--c-ink-3)", fontWeight: 600, marginBottom: 2 }}>{s === "before" ? BEFORE_LABEL : AFTER_LABEL}</div>
        <ScreenFrame
          beforeHtml={s === "before" ? html : null}
          afterHtml={s === "after" ? html : null}
          tokens={tokens}
          side={s}
          docHeight={screen.docHeight}
          label={frameLabel(screen, s)}
        />
      </div>
    );
    return (
      <div style={{ display: "flex", gap: SIDE_BY_SIDE_GAP }}>
        {half("before", screen.beforeHtml)}
        {half("after", screen.afterHtml)}
      </div>
    );
  }
  const shown = visibleSide(screen, side);
  return (
    <ScreenFrame
      key={screen.path}
      beforeHtml={screen.beforeHtml}
      afterHtml={screen.afterHtml}
      tokens={tokens}
      side={shown}
      docHeight={screen.docHeight}
      label={frameLabel(screen, shown)}
    />
  );
}

export function ScreensDetail({
  runId,
  suggestionId,
  uiFiles,
  detail,
  isOwner,
  profile,
  onChanged,
  applied = true,
  setupHref = null,
  profileLoaded = true,
  behaviorLikely = false,
}: {
  runId: number;
  suggestionId: number;
  uiFiles: ChangePreviewFile[];
  detail: unknown;
  isOwner: boolean;
  profile: ScreensProfile | null;
  /** Re-read the run after a draw request settles. */
  onChanged: () => void;
  /** False when the suggestion did not apply: no style changes, no drawing, no button. */
  applied?: boolean;
  /** Where the UI style profile is set up, for a workspace admin. Null for everyone else. */
  setupHref?: string | null;
  /** B2: false while the profile request is in flight. */
  profileLoaded?: boolean;
  /** A9: the same suggestion's behavior table is ready with at least one likely concern. */
  behaviorLikely?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [noKeyMessage, setNoKeyMessage] = useState<string | null>(null);
  const [requestFailed, setRequestFailed] = useState(false);
  const [larger, setLarger] = useState(false);
  // Shared by the column and the large view, so opening it shows what the thumbnail showed.
  const [screenIndex, setScreenIndex] = useState(0);
  const [side, setSide] = useState<ScreenSide>(DEFAULT_SIDE);
  // The large view's layout, remembered for as long as this page is open. Component state only.
  const [mode, setMode] = useState<LargeViewMode>("switch");
  const [bodyRef, bodyWidth] = useElementWidth();

  const mockup = (detail as { mockup?: unknown } | null)?.mockup ?? null;
  const state = mockupBlockState({ uiFiles, mockup, isOwner, noKeyMessage, requestPending: pending, requestFailed, applied });
  const tokens = frameTokens(profile);
  const stale = staleProfileLabel(profile);
  const neutral = neutralStylingNote(profile, profileLoaded);
  const conflict = behaviorConflictNote(behaviorLikely);

  const draw = async (redraw: boolean) => {
    setPending(true);
    setRequestFailed(false);
    try {
      await drawScreenMockup(runId, suggestionId, redraw);
    } catch (err) {
      const noKey = err instanceof ApiError ? noKeyMessageFrom(err.status, err.body) : null;
      if (noKey) setNoKeyMessage(noKey);
      else setRequestFailed(true);
    } finally {
      setPending(false);
      onChanged();
    }
  };

  const drawButton = (label: string, redraw: boolean) => (
    <Button type="button" size="sm" variant="outline" onClick={() => void draw(redraw)} disabled={pending}>
      {label}
    </Button>
  );

  const footer = (label: string, redraw: boolean) =>
    state.kind !== "hidden" && state.kind !== "drawing" && state.kind !== "not_applicable" ? (
      <div style={{ marginTop: 6 }}>
        {state.ownerOnly ? (
          <div style={muted}>{NOT_OWNER_NOTE}</div>
        ) : state.noKeyMessage ? (
          <div style={amber}>{state.noKeyMessage}</div>
        ) : state.canDraw ? (
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {drawButton(label, redraw)}
            <span style={muted}>{COST_NOTE}</span>
          </div>
        ) : null}
      </div>
    ) : null;

  return (
    <div>
      <StyleChangesSection detail={detail} applied={applied} />

      {state.kind !== "hidden" && (
        <section aria-label={MOCKUP_TITLE} style={{ margin: "8px 0 4px 19px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
            <span style={{ fontSize: "var(--fs-sm)", fontWeight: 600, color: "var(--c-ink)" }}>{MOCKUP_TITLE}</span>
            {stale && <span style={{ ...chip, color: "var(--c-amber)" }}>{stale}</span>}
          </div>

          {state.kind === "not_applicable" && (
            <div style={amber}>
              {state.sentence} {state.action}
            </div>
          )}

          {state.kind === "not_requested" && (
            <>
              <div style={muted}>{NOT_REQUESTED_NOTE}</div>
              {footer(DRAW_BUTTON, false)}
            </>
          )}

          {state.kind === "drawing" && (
            <>
              <div style={{ ...small, color: "var(--c-ink-3)" }} role="status">
                {DRAWING_NOTE}
              </div>
              <div style={{ marginTop: 6 }}>
                <Button type="button" size="sm" variant="outline" disabled>
                  {DRAW_BUTTON}
                </Button>
              </div>
            </>
          )}

          {(state.kind === "failed" || state.kind === "too_large") && (
            <>
              <div style={amber}>
                {state.sentence} {state.action}
              </div>
              {state.kind === "failed" ? footer(TRY_AGAIN_BUTTON, true) : footer(DRAW_AGAIN_BUTTON, true)}
            </>
          )}

          {state.kind === "ready" &&
            (() => {
              const pager = screenPager(state.screens.length, screenIndex);
              const screen = state.screens[pager.index];
              const shown = visibleSide(screen, side);
              const note = screenLayout(screen).note;
              const largeMode = effectiveMode(mode, screen, bodyWidth);
              const sideSwitch = showSideSwitch(screen) ? (
                <TwoButtons label={SIDE_GROUP_LABEL} options={SIDE_OPTIONS} value={shown} onChange={(v: ScreenSide) => setSide(v)} />
              ) : (
                note && <span style={muted}>{note}</span>
              );
              return (
                <>
                  {state.outdated && <div style={{ ...amber, marginBottom: 4 }}>{OUTDATED_NOTE}</div>}
                  {conflict && <div style={{ ...amber, marginBottom: 4 }}>{conflict}</div>}
                  <Labels screen={screen} />
                  {screen.movedFrom && <div style={{ ...muted, fontFamily: "var(--mono)", wordBreak: "break-all", marginBottom: 4 }}>{screen.movedFrom}</div>}
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", margin: "0 0 6px" }}>
                    {sideSwitch}
                    <Pager count={state.screens.length} index={pager.index} onChange={setScreenIndex} />
                  </div>
                  <figure style={{ margin: "0 0 10px" }}>
                    <ScreenFrame
                      key={screen.path}
                      beforeHtml={screen.beforeHtml}
                      afterHtml={screen.afterHtml}
                      tokens={tokens}
                      side={shown}
                      docHeight={screen.docHeight}
                      label={frameLabel(screen, shown)}
                      thumbnail
                      onOpen={() => setLarger(true)}
                      openLabel={OPEN_LARGER}
                    />
                    <figcaption style={{ ...small, fontFamily: "var(--mono)", color: "var(--c-ink-2)", marginTop: 4, wordBreak: "break-all" }}>
                      {screen.caption}
                    </figcaption>
                    <ScreenLists screen={screen} guessed={state.guessed} />
                  </figure>
                  {state.notDrawnLine && <div style={muted}>{state.notDrawnLine}</div>}
                  <NeutralStylingLine note={neutral} setupHref={setupHref} />
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setLarger(true)}>
                      <Maximize2 size={12} style={{ marginRight: 4 }} />
                      {OPEN_LARGER}
                    </Button>
                    {drawnAtLabel(state.completedAt) && <span style={muted}>{drawnAtLabel(state.completedAt)}</span>}
                  </div>
                  {footer(DRAW_AGAIN_BUTTON, true)}

                  <Dialog open={larger} onOpenChange={setLarger}>
                    <DialogContent
                      style={LARGE_VIEW_DIALOG_CONTENT}
                      onKeyDown={(e) => {
                        // Left and right flip Before and After in Switch. Focus never moves.
                        if (largeMode !== "switch") return;
                        const next = sideForKey(e.key, screen);
                        if (!next) return;
                        e.preventDefault();
                        setSide(next);
                      }}
                    >
                      <DialogHeader>
                        <DialogTitle>{MOCKUP_TITLE}</DialogTitle>
                        <DialogDescription style={{ fontFamily: "var(--mono)", wordBreak: "break-all" }}>{screen.caption}</DialogDescription>
                        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", paddingTop: 4 }}>
                          <span style={{ ...chip, color: "var(--c-ink)", fontWeight: 600 }}>{screen.stateLabel}</span>
                          {largeMode === "switch" && sideSwitch}
                          {sideBySideOffered(screen, bodyWidth) && (
                            <TwoButtons label={VIEW_MODE_GROUP_LABEL} options={MODE_OPTIONS} value={largeMode} onChange={(v: LargeViewMode) => setMode(v)} />
                          )}
                          <Pager count={state.screens.length} index={pager.index} onChange={setScreenIndex} />
                          {largeMode === "switch" && showSideSwitch(screen) && <span style={muted}>{FLIP_HINT}</span>}
                        </div>
                      </DialogHeader>
                      <div ref={bodyRef} style={SCROLLING_DIALOG_BODY}>
                        <LargeFrames screen={screen} tokens={tokens} side={shown} mode={largeMode} />
                        <div style={{ marginTop: 8 }}>
                          {conflict && <div style={{ ...amber, marginBottom: 4 }}>{conflict}</div>}
                          <Labels />
                          {screen.movedFrom && <div style={{ ...muted, fontFamily: "var(--mono)", wordBreak: "break-all" }}>{screen.movedFrom}</div>}
                          <ScreenLists screen={screen} guessed={state.guessed} />
                          <NeutralStylingLine note={neutral} setupHref={setupHref} />
                        </div>
                      </div>
                    </DialogContent>
                  </Dialog>
                </>
              );
            })()}
        </section>
      )}
    </div>
  );
}
