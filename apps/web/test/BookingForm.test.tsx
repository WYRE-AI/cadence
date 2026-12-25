import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { BookingForm } from "../src/components/BookingForm.js";
import type { IntakeQuestion } from "../src/api/types.js";

describe("BookingForm", () => {
  it("submits name, email, notes when valid", async () => {
    const onSubmit = vi.fn();
    render(<BookingForm onSubmit={onSubmit} submitting={false} />);
    await userEvent.type(screen.getByLabelText(/name/i), "Dana");
    await userEvent.type(screen.getByLabelText(/email/i), "dana@example.com");
    await userEvent.type(screen.getByLabelText(/notes/i), "looking forward");
    await userEvent.click(screen.getByRole("button", { name: /confirm booking/i }));
    expect(onSubmit).toHaveBeenCalledWith({ name: "Dana", email: "dana@example.com", notes: "looking forward", answers: [] });
  });

  it("does not submit with an invalid email", async () => {
    const onSubmit = vi.fn();
    render(<BookingForm onSubmit={onSubmit} submitting={false} />);
    await userEvent.type(screen.getByLabelText(/name/i), "Dana");
    await userEvent.type(screen.getByLabelText(/email/i), "not-an-email");
    await userEvent.click(screen.getByRole("button", { name: /confirm booking/i }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/valid email/i)).toBeInTheDocument();
  });

  it("disables the button while submitting", () => {
    render(<BookingForm onSubmit={() => {}} submitting={true} />);
    expect(screen.getByRole("button", { name: /confirm booking/i })).toBeDisabled();
  });

  const questions: IntakeQuestion[] = [
    { id: "q1", label: "Company", type: "text", required: true },
    { id: "q2", label: "What would you like to cover?", type: "textarea", required: false },
    { id: "q3", label: "How did you hear about us?", type: "select", required: false, options: ["Search", "Referral"] },
  ];

  it("renders intake questions including a select with placeholder and options", () => {
    render(<BookingForm onSubmit={() => {}} submitting={false} questions={questions} />);
    expect(screen.getByLabelText("Company *")).toBeInTheDocument();
    expect(screen.getByLabelText("What would you like to cover?")).toBeInTheDocument();
    const select = screen.getByLabelText("How did you hear about us?");
    expect(select.tagName).toBe("SELECT");
    expect(screen.getByRole("option", { name: "Select…" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Search" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Referral" })).toBeInTheDocument();
  });

  it("submits trimmed answers and omits empty ones", async () => {
    const onSubmit = vi.fn();
    render(<BookingForm onSubmit={onSubmit} submitting={false} questions={questions} />);
    await userEvent.type(screen.getByLabelText(/^name$/i), "Dana");
    await userEvent.type(screen.getByLabelText(/email/i), "dana@example.com");
    await userEvent.type(screen.getByLabelText("Company *"), "  Acme  ");
    await userEvent.selectOptions(screen.getByLabelText("How did you hear about us?"), "Referral");
    await userEvent.click(screen.getByRole("button", { name: /confirm booking/i }));
    expect(onSubmit).toHaveBeenCalledWith({
      name: "Dana",
      email: "dana@example.com",
      notes: "",
      answers: [
        { questionId: "q1", answer: "Acme" },
        { questionId: "q3", answer: "Referral" },
      ],
    });
  });

  it("blocks submission when a required question is unanswered, naming the question", async () => {
    const onSubmit = vi.fn();
    render(<BookingForm onSubmit={onSubmit} submitting={false} questions={questions} />);
    await userEvent.type(screen.getByLabelText(/^name$/i), "Dana");
    await userEvent.type(screen.getByLabelText(/email/i), "dana@example.com");
    await userEvent.click(screen.getByRole("button", { name: /confirm booking/i }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Please answer: Company")).toBeInTheDocument();
  });
});
