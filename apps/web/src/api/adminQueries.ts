import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AdminApiClient, EventTypeInput, AvailabilityData, CreatePollInput, RoutingFormInput, CaldavConnectInput } from "./admin.js";

export function useMe(api: AdminApiClient) {
  return useQuery({ queryKey: ["me"], queryFn: () => api.me(), retry: false });
}
export function useMyEventTypes(api: AdminApiClient) {
  return useQuery({ queryKey: ["admin", "event-types"], queryFn: () => api.listEventTypes() });
}
/** All staff users — the hosts picker's option list. */
export function useUsers(api: AdminApiClient) {
  return useQuery({ queryKey: ["admin", "users"], queryFn: () => api.listUsers() });
}
export function useSaveEventType(api: AdminApiClient) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id?: string; input: EventTypeInput }) =>
      vars.id ? api.updateEventType(vars.id, vars.input) : api.createEventType(vars.input),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["admin", "event-types"] }); },
  });
}
export function useAdminAvailability(api: AdminApiClient) {
  return useQuery({ queryKey: ["admin", "availability"], queryFn: () => api.getAvailability() });
}
export function useSaveAvailability(api: AdminApiClient) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: AvailabilityData) => api.saveAvailability(input),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["admin", "availability"] }); },
  });
}
export function usePolls(api: AdminApiClient) {
  return useQuery({ queryKey: ["admin", "polls"], queryFn: () => api.listPolls() });
}
export function usePoll(api: AdminApiClient, id: string) {
  return useQuery({ queryKey: ["admin", "polls", id], queryFn: () => api.getPoll(id) });
}
export function useCreatePoll(api: AdminApiClient) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreatePollInput) => api.createPoll(input),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["admin", "polls"] }); },
  });
}
export function useFinalizePoll(api: AdminApiClient) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: string; optionId: string }) => api.finalizePoll(vars.id, vars.optionId),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["admin", "polls"] }); },
  });
}
export function useCancelPoll(api: AdminApiClient) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.cancelPoll(id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["admin", "polls"] }); },
  });
}
export function useRoutingForms(api: AdminApiClient) {
  return useQuery({ queryKey: ["admin", "routing-forms"], queryFn: () => api.listRoutingForms() });
}
export function useRoutingForm(api: AdminApiClient, id: string) {
  return useQuery({ queryKey: ["admin", "routing-forms", id], queryFn: () => api.getRoutingForm(id), retry: false });
}
export function useSaveRoutingForm(api: AdminApiClient) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id?: string; input: RoutingFormInput }) =>
      vars.id ? api.updateRoutingForm(vars.id, vars.input) : api.createRoutingForm(vars.input),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["admin", "routing-forms"] }); },
  });
}
/** Owner-scoped analytics for the given ISO range; refetches when the range changes. */
export function useAnalytics(api: AdminApiClient, range: { from: string; to: string }) {
  return useQuery({
    queryKey: ["admin", "analytics", range.from, range.to],
    queryFn: () => api.getAnalytics(range.from, range.to),
  });
}
/** Past confirmed bookings the host can mark completed/no-show. The set-outcome
 *  mutation invalidates this key so a marked booking drops out of the list. */
export function usePastBookings(api: AdminApiClient) {
  return useQuery({
    queryKey: ["admin", "past-bookings"],
    queryFn: () => api.listPastBookings(),
  });
}
/** The host's connected calendars + whether Google is configured server-side. */
export function useCalendars(api: AdminApiClient) {
  return useQuery({ queryKey: ["admin", "calendars"], queryFn: () => api.listCalendars() });
}
export function useDisconnectCalendar(api: AdminApiClient) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.disconnectCalendar(id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["admin", "calendars"] }); },
  });
}
export function useSetPrimaryCalendar(api: AdminApiClient) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.setPrimaryCalendar(id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["admin", "calendars"] }); },
  });
}
/** Connect a CalDAV calendar via app password; on success the calendar list refetches. */
export function useConnectCaldav(api: AdminApiClient) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CaldavConnectInput) => api.connectCaldav(input),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["admin", "calendars"] }); },
  });
}
