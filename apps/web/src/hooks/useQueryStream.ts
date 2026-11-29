import { useCallback, useRef, useState } from "react";
import type { Column } from "@trace/shared-types";

export type StreamRow = unknown[];

export type StreamState =
  | { status: "idle" }
  | { status: "streaming"; columns: Column[]; rows: StreamRow[]; rowCount: number }
  | { status: "complete"; columns: Column[]; rows: StreamRow[]; rowCount: number; durationMs: number }
  | { status: "error"; message: string };

import { apiBase as API_BASE } from "../config";

// The query id returned by the authenticated POST is a single-use stream ticket,
// so the stream URL carries no credentials.
function streamUrl(queryId: string): string {
  return `${API_BASE}/queries/${queryId}/stream`;
}

export function useQueryStream() {
  const [state, setState] = useState<StreamState>({ status: "idle" });
  const esRef = useRef<EventSource | null>(null);

  const runStream = useCallback(async (sql: string, headers: Record<string, string>) => {
    esRef.current?.close();
    setState({ status: "streaming", columns: [], rows: [], rowCount: 0 });

    try {
      const res = await fetch(`${API_BASE}/queries`, {
        method: "POST",
        headers,
        body: JSON.stringify({ sql })
      });
      if (!res.ok) {
        const body = await res.json();
        setState({ status: "error", message: body?.error?.message ?? "Query failed" });
        return;
      }
      const { queryId } = (await res.json()) as { queryId: string };

      const es = new EventSource(streamUrl(queryId));
      esRef.current = es;

      let currentColumns: Column[] = [];
      let currentRows: StreamRow[] = [];

      es.addEventListener("data", (e) => {
        const payload = JSON.parse(e.data) as { columns: Column[]; rows: StreamRow[] };
        if (payload.columns.length && currentColumns.length === 0) {
          currentColumns = payload.columns;
        }
        currentRows = [...currentRows, ...payload.rows];
        setState({
          status: "streaming",
          columns: currentColumns,
          rows: currentRows,
          rowCount: currentRows.length
        });
      });

      es.addEventListener("progress", (e) => {
        const payload = JSON.parse(e.data) as { rowCount: number };
        setState((prev) =>
          prev.status === "streaming" ? { ...prev, rowCount: payload.rowCount } : prev
        );
      });

      es.addEventListener("complete", (e) => {
        const payload = JSON.parse(e.data) as {
          rowCount: number;
          durationMs: number;
          columns: Column[];
        };
        if (payload.columns.length && currentColumns.length === 0) {
          currentColumns = payload.columns;
        }
        setState({
          status: "complete",
          columns: currentColumns,
          rows: currentRows,
          rowCount: payload.rowCount,
          durationMs: payload.durationMs
        });
        es.close();
      });

      es.addEventListener("error", (e) => {
        let message = "Stream error";
        if (e instanceof MessageEvent && e.data) {
          try {
            const payload = JSON.parse(e.data) as { message?: string };
            message = payload.message ?? message;
          } catch {
            /* ignore */
          }
        }
        setState({ status: "error", message });
        es.close();
      });

      es.onerror = () => {
        if (es.readyState === EventSource.CLOSED) return;
        setState((prev) =>
          prev.status !== "complete" && prev.status !== "error"
            ? { status: "error", message: "Connection lost" }
            : prev
        );
        es.close();
      };
    } catch (err) {
      setState({
        status: "error",
        message: err instanceof Error ? err.message : "Unknown error"
      });
    }
  }, []);

  const cancel = useCallback(() => {
    esRef.current?.close();
    setState({ status: "idle" });
  }, []);

  return { state, runStream, cancel };
}
