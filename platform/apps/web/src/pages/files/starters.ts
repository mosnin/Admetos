import type { Draft } from "./draft";

export const starters: { name: string; summary: string; source: Draft }[] = [
  {
    name: "Meeting notes",
    summary: "Agenda, decisions and next steps",
    source: {
      name: "Meeting notes.md",
      mode: "markdown",
      text: "# Meeting notes\n\n**Date** · \n\n**Participants** · \n\n## Agenda\n\n- \n\n## Decisions\n\n- \n\n## Next steps\n\n| Action | Owner | Due |\n| --- | --- | --- |\n| | | |\n",
    },
  },
  {
    name: "Project brief",
    summary: "Scope, milestones and sign-off",
    source: {
      name: "Project brief.md",
      mode: "markdown",
      text: "# Project brief\n\n**Lead** · \n\n## Purpose\n\nWhat should change for the people using this?\n\n## Scope\n\n- \n\n## Success measures\n\n- \n\n## Timeline\n\n| Milestone | Owner | Date |\n| --- | --- | --- |\n| | | |\n\n## Risks and open questions\n\n- \n\n## Approval\n\n",
    },
  },
  {
    name: "Task tracker",
    summary: "Owners, due dates and status",
    source: {
      name: "Tasks.csv",
      mode: "table",
      text: "",
      rows: [
        ["Task", "Owner", "Due date", "Status", "Notes"],
        ["", "", "", "To do", ""],
        ["", "", "", "To do", ""],
        ["", "", "", "To do", ""],
      ],
    },
  },
  {
    name: "Expense log",
    summary: "Receipts, categories and amounts",
    source: {
      name: "Expenses.csv",
      mode: "table",
      text: "",
      rows: [
        ["Date", "Merchant", "Category", "Description", "Amount", "Currency", "Receipt link", "Reimbursed"],
        ["", "", "", "", "", "", "", ""],
        ["", "", "", "", "", "", "", ""],
      ],
    },
  },
];
