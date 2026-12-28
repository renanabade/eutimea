import { useQuery } from "@tanstack/react-query";
import type { StatisticsHistory, StatisticsPeriod, StatisticsResponse } from "@shared/statistics";
import type { RoutineInsightsResponse } from "@shared/routineInsights";
import { api } from "./api";

export function useStatistics(period: StatisticsPeriod, date: string) {
  return useQuery({
    queryKey: ["statistics", period, date],
    queryFn: () => api.get<StatisticsResponse>(`/statistics?period=${period}&date=${date}`),
    staleTime: 30_000,
    retry: (count, error) =>
      !(error instanceof Error && "status" in error && (error.status === 402 || error.status === 422)) && count < 1,
  });
}

/** Totals already counted in the account; available without Premium. */
export function useStatisticsPreview(enabled = true) {
  return useQuery({
    queryKey: ["statistics", "preview"],
    queryFn: () => api.get<StatisticsHistory>("/statistics/preview"),
    staleTime: 60_000,
    enabled,
  });
}

/** Routine patterns (shared/routineInsights.ts): without Premium, only the best period comes out with a value. */
export function useStatisticsInsights(enabled = true) {
  return useQuery({
    queryKey: ["statistics", "insights"],
    queryFn: () => api.get<RoutineInsightsResponse>("/statistics/insights"),
    staleTime: 60_000,
    enabled,
  });
}
