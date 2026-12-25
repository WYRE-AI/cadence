import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiClient } from "./client.js";
import type { BallotRequest, CreateBookingRequest } from "./types.js";

export function useAvailability(api: ApiClient, params: { eventTypeId: string; rangeStart: string; rangeEnd: string }) {
  return useQuery({
    queryKey: ["availability", params.eventTypeId, params.rangeStart, params.rangeEnd],
    queryFn: () => api.getAvailability(params),
  });
}

export function useEventType(api: ApiClient, id: string) {
  return useQuery({
    queryKey: ["event-type", id],
    queryFn: () => api.getEventType(id),
  });
}

export function useEventTypeBySlug(api: ApiClient, userSlug: string, eventSlug: string) {
  return useQuery({
    queryKey: ["event-type-by-slug", userSlug, eventSlug],
    queryFn: () => api.getEventTypeBySlug(userSlug, eventSlug),
    retry: false, // a dead slug URL should bounce to the landing page promptly
  });
}

export function useCreateBooking(api: ApiClient) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateBookingRequest) => api.createBooking(body),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["availability"] }); },
  });
}

export function useBooking(api: ApiClient, token: string) {
  return useQuery({
    queryKey: ["booking", token],
    queryFn: () => api.getBooking(token),
    retry: false, // a dead/cancelled reschedule token should show not-found promptly
  });
}

export function useReschedule(api: ApiClient) {
  return useMutation({
    mutationFn: (vars: { token: string; start: string; end: string }) =>
      api.reschedule(vars.token, { start: vars.start, end: vars.end }),
  });
}

export function useCancel(api: ApiClient) {
  return useMutation({ mutationFn: (token: string) => api.cancel(token) });
}

export function usePoll(api: ApiClient, id: string) {
  return useQuery({
    queryKey: ["poll", id],
    queryFn: () => api.getPoll(id),
    retry: false, // an unknown poll URL should show not-found promptly
  });
}

export function useCastBallot(api: ApiClient) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: string; ballot: BallotRequest }) => api.castBallot(vars.id, vars.ballot),
    onSuccess: (_data, vars) => { void qc.invalidateQueries({ queryKey: ["poll", vars.id] }); },
  });
}

export function useRoutingForm(api: ApiClient, userSlug: string, formSlug: string) {
  return useQuery({
    queryKey: ["routing-form", userSlug, formSlug],
    queryFn: () => api.getRoutingForm(userSlug, formSlug),
    retry: false, // an unknown routing-form URL should show not-found promptly
  });
}

export function useEvaluateRoutingForm(api: ApiClient, userSlug: string, formSlug: string) {
  return useMutation({
    mutationFn: (answers: { questionId: string; answer: string }[]) =>
      api.evaluateRoutingForm(userSlug, formSlug, answers),
  });
}
