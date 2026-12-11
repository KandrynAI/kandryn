import { useEffect, useState } from "react";
import {
  fetchJiraCriteriaFields,
  updateProject,
  ApiError,
  type JiraCriteriaField,
  type Project,
} from "@/services/api";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";

const groupLabel = "mb-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";

/**
 * Project settings, Jira projects only (0057): which Jira field a work item's
 * acceptance criteria are read from. Optional. With none chosen, or when the
 * field is empty on an issue, sync reads the description's Acceptance
 * Criteria section instead.
 */
export function JiraCriteriaFieldSection({ project, onSaved }: { project: Project; onSaved: (p: Project) => void }) {
  const { toast } = useToast();
  const savedId = project.jiraAcFieldId ?? "";
  const [fields, setFields] = useState<JiraCriteriaField[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choice, setChoice] = useState(savedId);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    fetchJiraCriteriaFields(project.id)
      .then((r) => live && setFields(r.fields))
      .catch((err) => {
        if (!live) return;
        // The server's own fixed sentence; Jira's text never reaches it.
        const body = err instanceof ApiError ? (err.body as { error?: unknown } | null) : null;
        setLoadError(typeof body?.error === "string" ? body.error : "Kandryn could not read the field list from Jira.");
        setFields([]);
      });
    return () => {
      live = false;
    };
  }, [project.id]);

  useEffect(() => setChoice(savedId), [savedId]);

  // The saved field stays selectable even when Jira's list no longer has it.
  const options: JiraCriteriaField[] = [...(fields ?? [])];
  if (project.jiraAcFieldId && !options.some((f) => f.id === project.jiraAcFieldId)) {
    options.unshift({ id: project.jiraAcFieldId, name: project.jiraAcFieldName ?? project.jiraAcFieldId });
  }

  const save = async () => {
    const picked = options.find((f) => f.id === choice) ?? null;
    setSaving(true);
    try {
      const updated = await updateProject(project.id, { jiraAcField: picked ? { id: picked.id, name: picked.name } : null });
      onSaved(updated);
      toast({ title: picked ? "Acceptance criteria field saved" : "Acceptance criteria field cleared" });
    } catch (err) {
      toast({ title: "Could not save the field", description: err instanceof ApiError ? err.message : undefined, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="mb-8">
      <div className={groupLabel}>Acceptance criteria</div>
      <div className="flex flex-col gap-3 rounded-md border bg-card p-4">
        <label htmlFor="jira-ac-field" className="block text-xs font-medium text-foreground">Jira field</label>
        <div className="flex items-center gap-2">
          <select
            id="jira-ac-field"
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
            disabled={fields === null || saving}
            className="h-9 w-72 rounded-md border bg-background px-2 text-sm"
          >
            <option value="">{fields === null ? "Loading fields…" : "None (read the description)"}</option>
            {options.map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
          <Button size="sm" className="h-9" onClick={save} disabled={saving || fields === null || choice === savedId}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
        {loadError && <p className="text-xs leading-relaxed" style={{ color: "var(--c-amber)" }}>{loadError}</p>}
        <p className="text-xs text-muted-foreground leading-relaxed">
          Kandryn reads each Jira item's acceptance criteria from this field. When no field is chosen, or the
          field is empty on an item, it uses the part of the description under a heading such as Acceptance
          Criteria, AC or Definition of Done. The description itself is not changed. Changes apply at the next Sync.
        </p>
      </div>
    </section>
  );
}
