import { describe, it, expect } from "vitest";
import { workflowStep } from "../src/schemas.js";

describe("workflowStep schema", () => {
  it("accepts a before-start step (offsetMin -1440)", () => {
    const s = {
      id: "wf1",
      offsetMin: -1440,
      recipient: "invitee",
      subject: "Prep checklist",
      body: "See you tomorrow!",
    };
    expect(workflowStep.parse(s)).toEqual(s);
  });

  it("accepts an after-start step (offsetMin +120)", () => {
    const s = {
      id: "wf2",
      offsetMin: 120,
      recipient: "host",
      subject: "Follow up",
      body: "Send the recap.",
    };
    expect(workflowStep.parse(s)).toEqual(s);
  });

  it("rejects an offset beyond +43200", () => {
    const s = {
      id: "wf3",
      offsetMin: 43201,
      recipient: "invitee",
      subject: "Too far",
      body: "Nope.",
    };
    expect(workflowStep.safeParse(s).success).toBe(false);
  });

  it("rejects an offset beyond -43200", () => {
    const s = {
      id: "wf4",
      offsetMin: -43201,
      recipient: "invitee",
      subject: "Too far back",
      body: "Nope.",
    };
    expect(workflowStep.safeParse(s).success).toBe(false);
  });

  it("rejects an empty subject", () => {
    const s = {
      id: "wf5",
      offsetMin: 0,
      recipient: "invitee",
      subject: "",
      body: "Body.",
    };
    expect(workflowStep.safeParse(s).success).toBe(false);
  });

  it("rejects a bad recipient", () => {
    const s = {
      id: "wf6",
      offsetMin: 0,
      recipient: "everyone",
      subject: "Hi",
      body: "Body.",
    };
    expect(workflowStep.safeParse(s).success).toBe(false);
  });
});
