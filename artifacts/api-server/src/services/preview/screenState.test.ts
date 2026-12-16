import { test } from "node:test";
import assert from "node:assert/strict";
import { groupScreens, screensAreaLabel, stateOfOps } from "../../../../../shared/types/screenState.js";

const f = (path: string, op: string, rule = "ui.component_file") => ({ path, op, rule });

test("the state comes from the operations: all created is new, all deleted is removed, else changed", () => {
  assert.equal(stateOfOps(["create"]), "new");
  assert.equal(stateOfOps(["create", "create"]), "new");
  assert.equal(stateOfOps(["delete"]), "removed");
  assert.equal(stateOfOps(["edit"]), "changed");
  assert.equal(stateOfOps(["create", "edit"]), "changed");
  assert.equal(stateOfOps([]), "changed");
});

test("stylesheets are not screens; an Angular component's files are one screen; Razor is flagged", () => {
  const g = groupScreens([
    f("src/app.css", "edit", "ui.styles"),
    f("x/a.component.html", "create"),
    f("x/a.component.scss", "create", "ui.styles"),
    f("x/a.component.ts", "create"),
    f("Views/Index.cshtml", "edit"),
  ]);
  assert.deepEqual(
    g.map((s) => [s.path, s.state, s.members.length, s.razor === true]),
    [
      ["x/a.component.ts", "new", 3, false],
      ["Views/Index.cshtml", "changed", 1, true],
    ],
  );
});

test("a move (same file name) and a rename (same folder and extension) pair into one changed screen", () => {
  const moved = groupScreens([f("src/pages/Screening.tsx", "delete"), f("src/screens/Screening.tsx", "create")]);
  assert.deepEqual(moved, [
    {
      path: "src/screens/Screening.tsx",
      state: "changed",
      fromPath: "src/pages/Screening.tsx",
      members: [
        { path: "src/screens/Screening.tsx", op: "create" },
        { path: "src/pages/Screening.tsx", op: "delete" },
      ],
    },
  ]);
  const renamed = groupScreens([f("src/Old.tsx", "delete"), f("src/New.tsx", "create")]);
  assert.equal(renamed.length, 1);
  assert.equal(renamed[0].fromPath, "src/Old.tsx");
});

test("an ambiguous pair is left alone: two creates for one delete stay new and removed", () => {
  const g = groupScreens([f("src/Old.tsx", "delete"), f("src/A.tsx", "create"), f("src/B.tsx", "create")]);
  assert.deepEqual(g.map((s) => [s.path, s.state]), [
    ["src/Old.tsx", "removed"],
    ["src/A.tsx", "new"],
    ["src/B.tsx", "new"],
  ]);
  // Different folders and different names: not a rename.
  const apart = groupScreens([f("a/One.tsx", "delete"), f("b/Two.vue", "create")]);
  assert.deepEqual(apart.map((s) => s.state), ["removed", "new"]);
});

test("the areas-touched label names the state", () => {
  assert.equal(screensAreaLabel(groupScreens([f("src/S.tsx", "create")])), "Screen (new)");
  assert.equal(screensAreaLabel(groupScreens([f("src/S.tsx", "edit")])), "Screen (changed)");
  assert.equal(screensAreaLabel(groupScreens([f("src/S.tsx", "delete")])), "Screen (removed)");
  assert.equal(
    screensAreaLabel(groupScreens([f("a/A.tsx", "create"), f("a/B.tsx", "edit"), f("b/C.vue", "edit")])),
    "Screens (1 new, 2 changed)",
  );
  assert.equal(screensAreaLabel(groupScreens([f("a.css", "edit", "ui.styles")])), null);
});
