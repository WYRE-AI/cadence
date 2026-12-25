import { describe, it, expectTypeOf } from "vitest";
import type {
  CalendarProvider,
  CalendarEventInput,
  ExternalRef,
  FreeBusyQuery,
} from "../src/provider.js";
import type { BusyInterval } from "../src/types.js";

describe("CalendarProvider port", () => {
  it("has the expected shape", () => {
    expectTypeOf<CalendarProvider["getFreeBusy"]>().parameters.toEqualTypeOf<
      [FreeBusyQuery]
    >();
    expectTypeOf<CalendarProvider["getFreeBusy"]>().returns.resolves.toEqualTypeOf<
      BusyInterval[]
    >();
    expectTypeOf<CalendarProvider["createEvent"]>().parameters.toEqualTypeOf<
      [CalendarEventInput]
    >();
    expectTypeOf<CalendarProvider["createEvent"]>().returns.resolves.toEqualTypeOf<ExternalRef>();
  });
});
