import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AC_CHAR_CAP,
  capCriteria,
  criteriaFromDescription,
  criteriaFromField,
  labelRank,
  mergeCriteria,
  pickCriteriaFields,
  resolveJiraCriteria,
  type AdfNode,
} from "./acceptanceCriteria.js";
import { splitCriteria } from "./preview/behaviorTableCore.js";

// ---- ADF builders, in the shapes Jira Cloud's REST v3 returns ---------------

const t = (text: string, marks?: string[]): AdfNode =>
  marks ? { type: "text", text, marks: marks.map((type) => ({ type })) } : { type: "text", text };
const p = (...content: AdfNode[]): AdfNode => ({ type: "paragraph", content });
const h = (level: number, text: string): AdfNode => ({ type: "heading", attrs: { level }, content: [t(text)] });
const br: AdfNode = { type: "hardBreak" };
const li = (...content: AdfNode[]): AdfNode => ({ type: "listItem", content });
const ul = (...items: AdfNode[]): AdfNode => ({ type: "bulletList", content: items });
const ol = (...items: AdfNode[]): AdfNode => ({ type: "orderedList", attrs: { order: 1 }, content: items });
const doc = (...content: AdfNode[]): AdfNode => ({ type: "doc", version: 1, content } as AdfNode);
const cell = (text: string, header = false): AdfNode => ({ type: header ? "tableHeader" : "tableCell", content: [p(t(text))] });
const row = (...cells: AdfNode[]): AdfNode => ({ type: "tableRow", content: cells });

const numbered = (text: string | null) => splitCriteria(text).criteria.map((c) => c.text);

// ---- The seven shapes from the brief ----------------------------------------

test("heading plus bullet list", () => {
  const d = doc(
    p(t("As a caseworker I want to see eligibility.")),
    h(2, "Acceptance Criteria"),
    ul(li(p(t("Shows the household size"))), li(p(t("Shows the income band")))),
    h(2, "Notes"),
    p(t("Not part of the criteria.")),
  );
  const out = criteriaFromDescription(d);
  assert.equal(out, "- Shows the household size\n- Shows the income band");
  assert.deepEqual(numbered(out), ["Shows the household size", "Shows the income band"]);
});

test("heading plus numbered list, honouring the list's start", () => {
  const d = doc(
    h(3, "acceptance criteria:"),
    { type: "orderedList", attrs: { order: 3 }, content: [li(p(t("Rejects an expired policy"))), li(p(t("Logs the rejection")))] },
  );
  const out = criteriaFromDescription(d);
  assert.equal(out, "3. Rejects an expired policy\n4. Logs the rejection");
  assert.deepEqual(numbered(out), ["Rejects an expired policy", "Logs the rejection"]);
});

test("bold line plus paragraph", () => {
  const d = doc(
    p(t("Background text.")),
    p(t("Acceptance Criteria", ["strong"])),
    p(t("The applicant sees a decision within one screen.")),
    p(t("Out of scope:", ["strong"])),
    p(t("Appeals.")),
  );
  const out = criteriaFromDescription(d);
  assert.equal(out, "The applicant sees a decision within one screen.");
  assert.deepEqual(numbered(out), ["The applicant sees a decision within one screen."]);
});

test("Given/When/Then stays one criterion", () => {
  const d = doc(
    h(2, "AC"),
    p(t("Given", ["strong"]), t(" a household of four")),
    p(t("When", ["strong"]), t(" income is under the limit")),
    p(t("Then", ["strong"]), t(" the result is eligible")),
  );
  const out = criteriaFromDescription(d);
  assert.equal(out, "Given a household of four\nWhen income is under the limit\nThen the result is eligible");
  assert.deepEqual(numbered(out), ["Given a household of four\nWhen income is under the limit\nThen the result is eligible"]);
});

test("a table gives one criterion per body row, header row dropped", () => {
  const d = doc(
    h(2, "Acceptance Criteria"),
    {
      type: "table",
      content: [
        row(cell("#", true), cell("Criterion", true)),
        row(cell("1"), cell("Shows the band")),
        row(cell("2"), cell("Hides the SSN")),
      ],
    },
  );
  const out = criteriaFromDescription(d);
  assert.equal(out, "- 1 | Shows the band\n- 2 | Hides the SSN");
  assert.deepEqual(numbered(out), ["1 | Shows the band", "2 | Hides the SSN"]);
});

test("no section gives null", () => {
  const d = doc(h(2, "Summary"), p(t("Acceptance of the terms is required.")), ul(li(p(t("A")))));
  assert.equal(criteriaFromDescription(d), null);
  assert.equal(criteriaFromDescription(null), null);
  assert.equal(criteriaFromDescription("Acceptance Criteria:\n- a"), null, "a plain string is not ADF");
});

test("two sections: both of the preferred label are joined; a less preferred one is left out", () => {
  const d = doc(
    h(2, "Acceptance Criteria"),
    ul(li(p(t("Part one works")))),
    h(2, "Definition of Done"),
    ul(li(p(t("Code reviewed")))),
    h(2, "Acceptance criteria"),
    ul(li(p(t("Part two works")))),
  );
  assert.equal(criteriaFromDescription(d), "- Part one works\n\n- Part two works");

  const onlyDod = doc(h(2, "Definition of Done"), ul(li(p(t("Code reviewed")))), h(2, "Success criteria"), p(t("Fewer calls.")));
  assert.equal(criteriaFromDescription(onlyDod), "- Code reviewed");
});

// ---- Further shapes ----------------------------------------------------------

test("the form Kandryn's own push writes: a colon label with bullet lines in one paragraph", () => {
  // plmWrite.composeBody + textToAdf: description, blank line, then this.
  const d = doc(
    p(t("Validate the policy before settlement.")),
    p(t("Acceptance Criteria:"), br, t("• Rejects a claim with no policy"), br, t("• Accepts an active policy")),
  );
  const out = criteriaFromDescription(d);
  assert.equal(out, "• Rejects a claim with no policy\n• Accepts an active policy");
  assert.deepEqual(numbered(out), ["Rejects a claim with no policy", "Accepts an active policy"]);
});

test("a plain line without a colon is not a heading", () => {
  assert.equal(criteriaFromDescription(doc(p(t("Acceptance criteria")), p(t("Text")))), null);
});

test("a heading section runs past lower headings and stops at the same level", () => {
  const d = doc(
    h(2, "Acceptance Criteria"),
    h(3, "Scenario: login"),
    p(t("Works.")),
    h(1, "Design"),
    p(t("Not criteria.")),
  );
  assert.equal(criteriaFromDescription(d), "Scenario: login\nWorks.");
});

test("nested items continue their parent, checklists keep their boxes", () => {
  const d = doc(
    h(2, "Acceptance Criteria"),
    ul(li(p(t("Shows totals")), ul(li(p(t("including tax")))))),
    {
      type: "taskList",
      content: [
        { type: "taskItem", attrs: { state: "DONE" }, content: [t("Saved draft")] },
        { type: "taskItem", attrs: { state: "TODO" }, content: [t("Submitted")] },
      ],
    },
  );
  const out = criteriaFromDescription(d);
  assert.equal(out, "- Shows totals\n  including tax\n- [x] Saved draft\n- [ ] Submitted");
  assert.deepEqual(numbered(out), ["Shows totals including tax", "Saved draft", "Submitted"]);
});

test("a heading inside a panel is found", () => {
  const d = doc({ type: "panel", attrs: { panelType: "info" }, content: [h(3, "Acceptance Criteria"), ul(li(p(t("A"))))] });
  assert.equal(criteriaFromDescription(d), "- A");
});

test("labelRank: case, colon and spacing do not matter; other words do", () => {
  assert.equal(labelRank("ACCEPTANCE  CRITERIA :"), 0);
  assert.equal(labelRank("ac"), 0);
  assert.equal(labelRank("Definition of done"), 1);
  assert.equal(labelRank("Success Criteria:"), 2);
  assert.equal(labelRank("Acceptance criteria for v2"), null);
});

// ---- Custom field -------------------------------------------------------------

test("custom field: rich text, plain text, lists, and shapes it cannot use", () => {
  assert.equal(criteriaFromField(doc(ul(li(p(t("A"))), li(p(t("B")))))), "- A\n- B");
  assert.equal(criteriaFromField("  One\nTwo  "), "One\nTwo");
  assert.equal(criteriaFromField(["A", { value: "B" }, { id: "3" }]), "- A\n- B");
  assert.equal(criteriaFromField({ value: "Single choice" }), "Single choice");
  assert.equal(criteriaFromField(42), null);
  assert.equal(criteriaFromField(""), null);
  assert.equal(criteriaFromField(undefined), null);
});

test("resolve: the field wins, the description is the fallback, else nothing", () => {
  const description = doc(h(2, "Acceptance Criteria"), ul(li(p(t("From description")))));
  assert.deepEqual(resolveJiraCriteria({ fieldValue: "From field", description }), { text: "From field", source: "jira_field" });
  assert.deepEqual(resolveJiraCriteria({ fieldValue: null, description }), { text: "- From description", source: "jira_description" });
  assert.deepEqual(resolveJiraCriteria({ fieldValue: "   ", description: doc(p(t("x"))) }), { text: null, source: null });
});

// ---- Cap ----------------------------------------------------------------------

test("cap: cut at the last full line under the limit", () => {
  const line = "x".repeat(99);
  const text = Array.from({ length: 200 }, () => line).join("\n"); // 19,999 chars
  const out = capCriteria(text)!;
  assert.ok(out.length <= AC_CHAR_CAP);
  assert.ok(out.split("\n").every((l) => l === line), "no line is cut in half");
  assert.equal(capCriteria("a\n\n\n\nb"), "a\n\nb");
  assert.equal(capCriteria("  \n "), null);
});

// ---- Merge rule ---------------------------------------------------------------

test("merge, Jira: Jira's criteria win; a null clears Jira's own, keeps typed ones", () => {
  const typed = { text: "Typed", source: "kandryn" as const };
  const unknown = { text: "Old", source: null };
  const fromJira = { text: "Was in Jira", source: "jira_description" as const };
  const incoming = { text: "From Jira", source: "jira_field" as const };
  const none = { text: null, source: null };

  assert.deepEqual(mergeCriteria("jira", typed, incoming), incoming);
  assert.deepEqual(mergeCriteria("jira", typed, none), typed);
  assert.deepEqual(mergeCriteria("jira", unknown, none), unknown);
  assert.deepEqual(mergeCriteria("jira", fromJira, none), none, "deleted in Jira, deleted here");
  assert.deepEqual(mergeCriteria("jira", none, none), none);
});

test("merge, Azure DevOps: the old rule, with no source recorded", () => {
  const typed = { text: "Typed", source: "kandryn" as const };
  assert.deepEqual(mergeCriteria("azure-devops", typed, { text: "From ADO", source: null }), { text: "From ADO", source: null });
  assert.deepEqual(mergeCriteria("azure-devops", typed, { text: null, source: null }), typed);
});

// ---- Field picker -------------------------------------------------------------

test("field picker: custom text and list fields only, likely names first", () => {
  const raw = [
    { id: "summary", name: "Summary", custom: false, schema: { type: "string" } },
    { id: "customfield_10001", name: "Story points", custom: true, schema: { type: "number" } },
    { id: "customfield_10002", name: "Business notes", custom: true, schema: { type: "string" } },
    { id: "customfield_10003", name: "Acceptance Criteria", custom: true, schema: { type: "string" } },
    { id: "customfield_10004", name: "Checklist", custom: true, schema: { type: "array", items: "option" } },
    { id: "customfield_10005", name: "Team", custom: true, schema: { type: "array", items: "user" } },
    { id: "bad id", name: "Injected", custom: true, schema: { type: "string" } },
  ];
  assert.deepEqual(pickCriteriaFields(raw), [
    { id: "customfield_10003", name: "Acceptance Criteria" },
    { id: "customfield_10002", name: "Business notes" },
    { id: "customfield_10004", name: "Checklist" },
  ]);
  assert.deepEqual(pickCriteriaFields({ not: "an array" }), []);
});
