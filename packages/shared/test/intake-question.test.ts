import { describe, it, expect } from "vitest";
import { intakeQuestion } from "../src/schemas.js";

describe("intakeQuestion schema", () => {
  it("accepts a text question", () => {
    const q = { id: "q1", label: "Company name?", type: "text", required: true };
    expect(intakeQuestion.parse(q)).toEqual(q);
  });

  it("accepts a select question with options", () => {
    const q = {
      id: "q2",
      label: "Team size?",
      type: "select",
      required: false,
      options: ["1-10", "11-50"],
    };
    expect(intakeQuestion.parse(q)).toEqual(q);
  });

  it("rejects a select question without options", () => {
    const q = { id: "q3", label: "Pick one", type: "select", required: true };
    expect(intakeQuestion.safeParse(q).success).toBe(false);
  });

  it("rejects an empty label", () => {
    const q = { id: "q4", label: "", type: "text", required: false };
    expect(intakeQuestion.safeParse(q).success).toBe(false);
  });
});
