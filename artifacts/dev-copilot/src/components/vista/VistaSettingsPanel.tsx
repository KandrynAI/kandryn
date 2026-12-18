import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { ApiError, fetchVistaSettings, saveVistaRelease, saveVistaSettings, type OwnedPackages, type VistaRelease } from "@/services/api";
import {
  RELEASE_INTRO,
  TEST_NAMING_LABELS,
  formFrom,
  patchLabel,
  releaseDirty,
  releaseProblems,
  toReleasePayload,
  type ReleaseForm,
} from "@/lib/vistaReleaseView";
import {
  AMBER,
  INTRO,
  READ_ONLY_NOTE,
  addPackage,
  addPrefix,
  isDirty,
  remove,
  statusLine,
  suggestions,
  toPayload,
  validPrefix,
} from "@/lib/vistaSettingsView";

const groupLabel = "mb-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";

/**
 * Owned VistA packages (M-2c). Shown only where the server says the project's
 * workspace has M support. Every member reads it; only a workspace admin can
 * change it, and the server refuses anyone else. Wording in lib/vistaSettingsView.ts.
 */
export default function VistaSettingsPanel({ projectId }: { projectId: number }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["project", projectId, "vista-settings"],
    queryFn: () => fetchVistaSettings(projectId),
  });
  const saved: OwnedPackages | null = data && data.applicable ? data.owned : null;
  const [packages, setPackages] = useState<string[]>([]);
  const [prefixes, setPrefixes] = useState<string[]>([]);
  const [pkgInput, setPkgInput] = useState("");
  const [prefixInput, setPrefixInput] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setPackages(saved?.packages ?? []);
    setPrefixes(saved?.prefixes ?? []);
  }, [saved?.packages.join("\n"), saved?.prefixes.join("\n")]);

  if (isLoading) return <div className="text-sm text-muted-foreground">Loading…</div>;
  if (error || !data) {
    return (
      <div className="text-sm" style={{ color: AMBER }}>
        {error instanceof ApiError ? error.message : "The VistA settings could not be loaded."}
      </div>
    );
  }
  if (!data.applicable) {
    return <div className="text-sm text-muted-foreground">VistA settings apply only to a project whose workspace has M support turned on.</div>;
  }
  const canEdit = data.canEdit;
  const offered = suggestions(data.knownPackages, packages);
  const prefixBad = prefixInput.trim() !== "" && !validPrefix(prefixInput);

  const save = async () => {
    setSaving(true);
    try {
      await saveVistaSettings(projectId, toPayload(packages, prefixes));
      toast({ title: "Owned packages saved" });
      qc.invalidateQueries({ queryKey: ["project", projectId, "vista-settings"] });
    } catch (err) {
      toast({ title: "Could not save", description: err instanceof ApiError ? err.message : "Try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const chip = (label: string, onRemove: () => void) => (
    <span
      key={label}
      className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs"
      style={{ borderColor: "var(--c-border)", background: "var(--c-surface)" }}
    >
      {label}
      {canEdit && (
        <button aria-label={`Remove ${label}`} onClick={onRemove} className="text-muted-foreground hover:text-foreground">
          <X className="h-3 w-3" />
        </button>
      )}
    </span>
  );

  return (
    <>
    <section className="mb-8" data-testid="vista-settings">
      <div className={groupLabel}>Owned packages</div>
      <div className="flex flex-col gap-4 rounded-md border bg-card p-4 text-sm">
        <p className="text-muted-foreground">{INTRO}</p>
        <p>{statusLine(saved)}</p>
        {!canEdit && <p className="text-muted-foreground">{READ_ONLY_NOTE}</p>}

        <div>
          <label className="mb-1.5 block text-xs font-medium text-foreground">Packages</label>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {packages.length === 0 ? <span className="text-xs text-muted-foreground">None</span> : packages.map((p) => chip(p, () => setPackages(remove(packages, p))))}
          </div>
          {canEdit && (
            <div className="flex items-center gap-2">
              <Input
                list={`vista-packages-${projectId}`}
                value={pkgInput}
                onChange={(e) => setPkgInput(e.target.value)}
                placeholder="Package name, as the package list writes it"
                className="h-9"
              />
              <datalist id={`vista-packages-${projectId}`}>
                {offered.map((k) => (
                  <option key={k} value={k} />
                ))}
              </datalist>
              <Button
                size="sm"
                variant="outline"
                className="h-9"
                disabled={!pkgInput.trim()}
                onClick={() => {
                  setPackages(addPackage(packages, pkgInput));
                  setPkgInput("");
                }}
              >
                Add
              </Button>
            </div>
          )}
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-foreground">Routine name prefixes</label>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {prefixes.length === 0 ? <span className="text-xs text-muted-foreground">None</span> : prefixes.map((p) => chip(p, () => setPrefixes(remove(prefixes, p))))}
          </div>
          {canEdit && (
            <>
              <div className="flex items-center gap-2">
                <Input value={prefixInput} onChange={(e) => setPrefixInput(e.target.value)} placeholder="For example SD" className="h-9 max-w-[200px]" />
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9"
                  disabled={!prefixInput.trim() || prefixBad}
                  onClick={() => {
                    setPrefixes(addPrefix(prefixes, prefixInput));
                    setPrefixInput("");
                  }}
                >
                  Add
                </Button>
              </div>
              {prefixBad && (
                <p className="mt-1 text-xs" style={{ color: AMBER }}>
                  A prefix is 1 to 8 letters or digits and starts with a letter.
                </p>
              )}
            </>
          )}
        </div>

        {canEdit && (
          <div>
            <Button size="sm" onClick={save} disabled={saving || !isDirty(saved, packages, prefixes)}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        )}
      </div>
    </section>
    <ReleaseSection projectId={projectId} saved={data.release ?? null} canEdit={canEdit} />
    </>
  );
}

/**
 * Release settings (M-3a), beside the owned packages: what Kandryn writes on
 * line 1 and line 2 of an M routine. Same rule as above: every member reads,
 * only a workspace admin changes, and each change is audited on the server.
 */
function ReleaseSection({ projectId, saved, canEdit }: { projectId: number; saved: VistaRelease | null; canEdit: boolean }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [form, setForm] = useState<ReleaseForm>(formFrom(saved));
  const [saving, setSaving] = useState(false);
  useEffect(() => setForm(formFrom(saved)), [JSON.stringify(saved)]);
  const problems = releaseProblems(form);
  const set = (k: keyof ReleaseForm) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const save = async () => {
    setSaving(true);
    try {
      await saveVistaRelease(projectId, toReleasePayload(form));
      toast({ title: "Release settings saved" });
      qc.invalidateQueries({ queryKey: ["project", projectId, "vista-settings"] });
    } catch (err) {
      toast({ title: "Could not save", description: err instanceof ApiError ? err.message : "Try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const field = (label: string, k: "packageVersion" | "patchId" | "siteProgrammer", placeholder: string, shown: string) => (
    <div>
      <label className="mb-1.5 block text-xs font-medium text-foreground">{label}</label>
      {canEdit ? (
        <Input value={form[k]} onChange={set(k)} placeholder={placeholder} className="h-9 max-w-[320px]" />
      ) : (
        <p>{shown}</p>
      )}
    </div>
  );

  return (
    <section className="mb-8" data-testid="vista-release">
      <div className={groupLabel}>Release</div>
      <div className="flex flex-col gap-4 rounded-md border bg-card p-4 text-sm">
        <p className="text-muted-foreground">{RELEASE_INTRO}</p>
        {!canEdit && <p className="text-muted-foreground">{READ_ONLY_NOTE}</p>}
        {field("Package version", "packageVersion", "For example 5.3", saved?.packageVersion ?? "Not set")}
        {field("Patch id this work ships under", "patchId", "To be assigned", patchLabel(saved))}
        {field("Site and programmer text for line 1 of a new routine", "siteProgrammer", "For example ISF/AB", saved?.siteProgrammer ?? "Not set")}
        <fieldset>
          <legend className="mb-1.5 block text-xs font-medium text-foreground">Test routines</legend>
          {canEdit ? (
            <div className="flex gap-4">
              {(Object.keys(TEST_NAMING_LABELS) as ReleaseForm["testNaming"][]).map((k) => (
                <label key={k} className="inline-flex items-center gap-1.5">
                  <input type="radio" name={`test-naming-${projectId}`} checked={form.testNaming === k} onChange={() => setForm({ ...form, testNaming: k })} />
                  {TEST_NAMING_LABELS[k]}
                </label>
              ))}
            </div>
          ) : (
            <p>{TEST_NAMING_LABELS[saved?.testNaming ?? "namespaced"]}</p>
          )}
        </fieldset>
        {canEdit && problems.length > 0 && (
          <ul className="text-xs" style={{ color: AMBER }}>
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        {canEdit && (
          <div>
            <Button size="sm" onClick={save} disabled={saving || problems.length > 0 || !releaseDirty(saved, form)}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
