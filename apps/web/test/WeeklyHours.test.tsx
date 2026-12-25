import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { WeeklyHours } from "../src/components/WeeklyHours.js";
import type { DailyWindow } from "@cadence/shared";

describe("WeeklyHours", () => {
  it("renders all 7 weekdays", () => {
    render(<WeeklyHours value={[]} onChange={() => {}} />);
    for (const d of ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]) {
      expect(screen.getByText(d)).toBeInTheDocument();
    }
  });

  it("shows existing windows as enabled with their times", () => {
    const value: DailyWindow[] = [{ weekday: 1, startLocal: "09:00", endLocal: "17:00" }];
    render(<WeeklyHours value={value} onChange={() => {}} />);
    const monToggle = screen.getByLabelText(/enable Monday/i) as HTMLInputElement;
    expect(monToggle.checked).toBe(true);
    expect((screen.getByLabelText(/Monday start/i) as HTMLInputElement).value).toBe("09:00");
  });

  it("emits a new window when a day is enabled", async () => {
    const onChange = vi.fn();
    render(<WeeklyHours value={[]} onChange={onChange} />);
    await userEvent.click(screen.getByLabelText(/enable Tuesday/i));
    expect(onChange).toHaveBeenCalledWith([
      { weekday: 2, startLocal: "09:00", endLocal: "17:00" },
    ]);
  });

  describe("copy to other days", () => {
    const monday: DailyWindow[] = [{ weekday: 1, startLocal: "10:00", endLocal: "15:00" }];

    it("shows a copy button only for enabled days", () => {
      render(<WeeklyHours value={monday} onChange={() => {}} />);
      expect(screen.getByLabelText(/copy Monday hours/i)).toBeInTheDocument();
      expect(screen.queryByLabelText(/copy Tuesday hours/i)).not.toBeInTheDocument();
    });

    it("copies the source day's times onto the checked days (enabling them) in one onChange", async () => {
      const onChange = vi.fn();
      render(<WeeklyHours value={monday} onChange={onChange} />);
      await userEvent.click(screen.getByLabelText(/copy Monday hours/i));
      // targets default to unchecked
      expect((screen.getByLabelText(/copy to Wednesday/i) as HTMLInputElement).checked).toBe(false);
      await userEvent.click(screen.getByLabelText(/copy to Wednesday/i));
      await userEvent.click(screen.getByLabelText(/copy to Friday/i));
      await userEvent.click(screen.getByRole("button", { name: /apply/i }));
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith([
        { weekday: 1, startLocal: "10:00", endLocal: "15:00" }, // source untouched
        { weekday: 3, startLocal: "10:00", endLocal: "15:00" },
        { weekday: 5, startLocal: "10:00", endLocal: "15:00" },
      ]);
    });

    it("overwrites an already-enabled target's times and leaves unchecked days alone", async () => {
      const onChange = vi.fn();
      const value: DailyWindow[] = [
        { weekday: 1, startLocal: "10:00", endLocal: "15:00" }, // source
        { weekday: 2, startLocal: "08:00", endLocal: "12:00" }, // target, will be overwritten
        { weekday: 4, startLocal: "13:00", endLocal: "14:00" }, // unchecked, must stay
      ];
      render(<WeeklyHours value={value} onChange={onChange} />);
      await userEvent.click(screen.getByLabelText(/copy Monday hours/i));
      await userEvent.click(screen.getByLabelText(/copy to Tuesday/i));
      await userEvent.click(screen.getByRole("button", { name: /apply/i }));
      expect(onChange).toHaveBeenCalledWith([
        { weekday: 1, startLocal: "10:00", endLocal: "15:00" },
        { weekday: 2, startLocal: "10:00", endLocal: "15:00" }, // overwritten
        { weekday: 4, startLocal: "13:00", endLocal: "14:00" }, // untouched
      ]);
    });

    it("does not offer the source day as a copy target", async () => {
      render(<WeeklyHours value={monday} onChange={() => {}} />);
      await userEvent.click(screen.getByLabelText(/copy Monday hours/i));
      expect(screen.queryByLabelText(/copy to Monday/i)).not.toBeInTheDocument();
      expect(screen.getByLabelText(/copy to Sunday/i)).toBeInTheDocument();
    });

    it("closes the popover on Escape without emitting", async () => {
      const onChange = vi.fn();
      render(<WeeklyHours value={monday} onChange={onChange} />);
      await userEvent.click(screen.getByLabelText(/copy Monday hours/i));
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      await userEvent.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(onChange).not.toHaveBeenCalled();
    });
  });
});
