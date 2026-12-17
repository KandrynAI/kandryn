import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { ApiError, fetchVistaSettings, saveVistaSettings, type OwnedPackages } from "@/services/api";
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
  );
}
