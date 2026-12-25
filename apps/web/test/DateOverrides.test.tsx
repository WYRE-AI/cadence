import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { DateOverrides } from "../src/components/DateOverrides.js";
import type { DateOverride } from "@cadence/shared";

describe("DateOverrides", () => {
  it("lists existing overrides", () => {
    const value: DateOverride[] = [{ date: "2026-12-25", windows: [] }];
    render(<DateOverrides value={value} onChange={() => {}} />);
    expect((screen.getByDisplayValue("2026-12-25"))).toBeInTheDocument();
    expect(screen.getByText(/unavailable/i)).toBeInTheDocument();
  });

  it("adds a new unavailable override", async () => {
    const onChange = vi.fn();
    render(<DateOverrides value={[]} onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: /add day off/i }));
    expect(onChange).toHaveBeenCalledWith([{ date: "", windows: [] }]);
  });

  it("removes an override", async () => {
    const onChange = vi.fn();
    render(<DateOverrides value={[{ date: "2026-12-25", windows: [] }]} onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: /remove/i }));
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
