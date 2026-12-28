import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useLocalReadingTracks, useReadingConnection, writeReadingIfLocal } from "./reading";
import { isoDayInTimeZone, useToday } from "./useToday";
import { useAuth } from "./auth";
import { selectCurrentTrack } from "./readingProjection";

export const READING_STATES = ["want_to_read", "reading", "paused", "finished", "abandoned"] as const;
export type ReadingState = (typeof READING_STATES)[number];
export interface ReadingTrack {
  id: string;
  source_id: string;
  item_id: string;
  status: ReadingState;
  progress_page: number | null;
  progress_percent: number | null;
  today: boolean;
  daily_entries: number;
}

/**
 * Tracks use the same encrypted queue as Reading. While the replica is ready, each action is projected locally and
 * preserved for the next sync; HTTP remains only as a fallback.
 */
export function useReadingTracks(sourceId: string) {
  const qc = useQueryClient(),
    { runtime } = useReadingConnection(),
    { data: user } = useAuth();
  const local = useLocalReadingTracks(sourceId);
  const date = useToday();
  const key = ["reading-tracks", sourceId, date.getTime()] as const;
  const remote = useQuery({
    queryKey: key,
    queryFn: () =>
      api.get<{ tracks: ReadingTrack[] }>(sourceId ? `/reading/sources/${sourceId}/tracks` : "/reading/tracks"),
    enabled: !local.isSuccess,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["reading-tracks"] });
    void qc.invalidateQueries({ queryKey: ["reading-local"] });
  };
  const start = useMutation({
    networkMode: "always",
    mutationFn: async ({ itemId, status }: { itemId: string; status: Exclude<ReadingState, "finished"> }) => {
      const id = crypto.randomUUID();
      if (
        await writeReadingIfLocal(
          runtime,
          sourceId,
          { type: "track.create", id, source_id: sourceId, data: { item_id: itemId, status } },
          "reading_list",
        )
      )
        return {
          track: {
            id,
            source_id: sourceId,
            item_id: itemId,
            status,
            progress_page: null,
            progress_percent: null,
            today: false,
            daily_entries: 0,
          } as ReadingTrack,
        };
      return api.post<{ track: ReadingTrack }>(`/reading/items/${itemId}/tracks`, { source_id: sourceId, status });
    },
    onSuccess: refresh,
  });
  const update = useMutation({
    networkMode: "always",
    mutationFn: async ({
      trackId,
      body,
    }: {
      trackId: string;
      body: Partial<{ status: Exclude<ReadingState, "finished">; page: number | null; percent: number | null }>;
    }) => {
      if (
        await writeReadingIfLocal(
          runtime,
          sourceId,
          {
            type: "track.update",
            id: trackId,
            source_id: sourceId,
            data: {
              ...(body.status === undefined ? {} : { status: body.status }),
              ...(body.page === undefined ? {} : { page: body.page }),
              ...(body.percent === undefined ? {} : { percent: body.percent }),
            },
          },
          "reading_list",
        )
      )
        return { trackId };
      return api.patch<{ track: ReadingTrack }>(`/reading/tracks/${trackId}`, body);
    },
    onSuccess: refresh,
  });
  const today = useMutation({
    networkMode: "always",
    mutationFn: async ({ trackId, page, percent }: { trackId: string; page?: number; percent?: number }) => {
      const localDate = isoDayInTimeZone(new Date(), user?.time_zone);
      if (
        await writeReadingIfLocal(
          runtime,
          sourceId,
          {
            type: "daily.set",
            id: `${trackId}|${localDate}`,
            source_id: sourceId,
            data: {
              track_id: trackId,
              local_date: localDate,
              ...(page === undefined ? {} : { page }),
              ...(percent === undefined ? {} : { percent }),
            },
          },
          "reading_list",
        )
      )
        return { trackId, localDate };
      return api.post(`/reading/tracks/${trackId}/today`, {
        ...(page === undefined ? {} : { page }),
        ...(percent === undefined ? {} : { percent }),
      });
    },
    onSuccess: refresh,
  });
  const finish = useMutation({
    networkMode: "always",
    mutationFn: async (trackId: string) => {
      if (
        await writeReadingIfLocal(
          runtime,
          sourceId,
          { type: "track.update", id: trackId, source_id: sourceId, data: { finish: true } },
          "reading_list",
        )
      )
        return { trackId };
      return api.post<{ track: ReadingTrack }>(`/reading/tracks/${trackId}/finish`, {});
    },
    onSuccess: refresh,
  });
  const all = local.isSuccess ? local.data : (remote.data?.tracks ?? []);
  return {
    ...remote,
    ready: local.isSuccess || remote.isSuccess,
    isLoading: local.isSuccess ? false : remote.isLoading,
    start,
    update,
    today,
    finish,
    tracks: all,
    byItem: new Map(
      [...new Set(all.map((track) => track.item_id))].map((itemId) => [itemId, selectCurrentTrack(all, itemId)!]),
    ),
  };
}
