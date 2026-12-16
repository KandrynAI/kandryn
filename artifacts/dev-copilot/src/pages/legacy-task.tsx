import { useGetTask, getGetTaskQueryKey } from "@workspace/api-client-react";
import { useParams, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { TaskStatusBadge } from "./tasks";

/**
 * A task from the old single-task flow, read only (TA-8). The flow's screens,
 * navigation and writes are closed; its data stays readable by its owner here.
 * Every change now happens on a project's board.
 */
export const LEGACY_TASK_CLOSED =
  "The old single-task flow is closed. This task is kept so you can read it, but it can no longer be changed or committed.";

export default function LegacyTask() {
  const params = useParams();
  const id = parseInt(params.id || "0", 10);
  const [, navigate] = useLocation();
  const { data: task, isLoading, isError } = useGetTask(id, {
    query: { enabled: !!id, queryKey: getGetTaskQueryKey(id), retry: false },
  });

  if (isLoading) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 px-6 py-6">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-40" />
      </div>
    );
  }

  if (isError || !task) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-6">
        <p className="text-sm text-muted-foreground">This task could not be found.</p>
        <Button variant="link" className="px-0" onClick={() => navigate("/dashboard")}>
          Go to the dashboard
        </Button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-6 py-6">
      <div
        className="rounded-md border px-4 py-3 text-[13px]"
        style={{ borderColor: "var(--c-amber)", background: "var(--c-amber-bg)", color: "var(--c-ink-2)" }}
        role="status"
      >
        {LEGACY_TASK_CLOSED} Create a project and run the work from its board.
      </div>
      <div className="flex items-center gap-3">
        <h1 className="text-lg font-semibold tracking-tight">{task.title}</h1>
        <TaskStatusBadge status={task.status} />
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Description</CardTitle>
        </CardHeader>
        <CardContent className="whitespace-pre-wrap text-sm text-muted-foreground">
          {task.description || "No description."}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Acceptance criteria</CardTitle>
        </CardHeader>
        <CardContent className="whitespace-pre-wrap text-sm text-muted-foreground">
          {task.acceptanceCriteria || "None recorded."}
        </CardContent>
      </Card>
      {task.linkedCommit && (
        <p className="text-xs text-muted-foreground">
          Linked commit: <span className="font-mono">{task.linkedCommit}</span>
        </p>
      )}
    </div>
  );
}
