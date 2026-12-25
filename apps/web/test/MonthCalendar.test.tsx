import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { DateTime } from "luxon";
import { MonthCalendar } from "../src/components/MonthCalendar.js";

// June 2026 starts on a Monday (2026-06-01 is a Monday). With a Sunday-first
// grid that means exactly 1 leading blank cell before the 1st.
const june = DateTime.fromISO("2026-06-01", { zone: "America/New_York" });

function renderCalendar(overrides: Partial<React.ComponentProps<typeof MonthCalendar>> = {}) {
  const props: React.ComponentProps<typeof MonthCalendar> = {
    month: june,
    availableDays: new Set(["2026-06-03", "2026-06-10"]),
    selectedDay: null,
    minDay: "2026-06-01",
    onSelectDay: () => {},
    onPrevMonth: () => {},
    onNextMonth: () => {},
    canGoPrev: true,
    canGoNext: true,
    ...overrides,
  };
  return render(<MonthCalendar {...props} />);
}

describe("MonthCalendar", () => {
  it("renders the month + year header", () => {
    renderCalendar();
    expect(screen.getByText("June 2026")).toBeInTheDocument();
  });

  it("renders a day button for every day of the month", () => {
    renderCalendar();
    // June has 30 days; each appears as a gridcell with its day number.
    for (let d = 1; d <= 30; d++) {
      expect(screen.getByRole("gridcell", { name: new RegExp(`June ${d},`) })).toBeInTheDocument();
    }
  });

  it("renders leading blanks for the first-of-month weekday", () => {
    const { container } = renderCalendar();
    // 2026-06-01 is a Monday → 1 leading blank cell (Sunday).
    const blanks = container.querySelectorAll('[data-blank="true"]');
    expect(blanks.length).toBe(1);
  });

  it("only enables days in availableDays; others are disabled", () => {
    renderCalendar();
    const open = screen.getByRole("gridcell", { name: /June 3,/ });
    const closed = screen.getByRole("gridcell", { name: /June 4,/ });
    expect(within(open).getByRole("button")).toBeEnabled();
    expect(within(closed).getByRole("button")).toBeDisabled();
  });

  it("disables days before minDay even when 'available'", () => {
    renderCalendar({
      minDay: "2026-06-15",
      availableDays: new Set(["2026-06-03", "2026-06-20"]),
    });
    expect(within(screen.getByRole("gridcell", { name: /June 3,/ })).getByRole("button")).toBeDisabled();
    expect(within(screen.getByRole("gridcell", { name: /June 20,/ })).getByRole("button")).toBeEnabled();
  });

  it("fires onSelectDay with the iso day key when an available day is clicked", async () => {
    const onSelectDay = vi.fn();
    renderCalendar({ onSelectDay });
    await userEvent.click(within(screen.getByRole("gridcell", { name: /June 10,/ })).getByRole("button"));
    expect(onSelectDay).toHaveBeenCalledWith("2026-06-10");
  });

  it("marks the selected day pressed", () => {
    renderCalendar({ selectedDay: "2026-06-10" });
    expect(within(screen.getByRole("gridcell", { name: /June 10,/ })).getByRole("button")).toHaveAttribute("aria-pressed", "true");
  });

  it("fires onPrevMonth / onNextMonth and respects canGoPrev / canGoNext", async () => {
    const onPrevMonth = vi.fn();
    const onNextMonth = vi.fn();
    renderCalendar({ onPrevMonth, onNextMonth });
    await userEvent.click(screen.getByRole("button", { name: /previous month/i }));
    await userEvent.click(screen.getByRole("button", { name: /next month/i }));
    expect(onPrevMonth).toHaveBeenCalledTimes(1);
    expect(onNextMonth).toHaveBeenCalledTimes(1);
  });

  it("disables the prev/next buttons when canGoPrev/canGoNext are false", () => {
    renderCalendar({ canGoPrev: false, canGoNext: false });
    expect(screen.getByRole("button", { name: /previous month/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /next month/i })).toBeDisabled();
  });
});
