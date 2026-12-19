/**
 * Connects the dashboard to the warning network (Part A's WebSocket), or runs
 * the built-in mock scenario when there is no WebSocket URL or ?mock=1 is set.
 */
import { useEffect, useRef, useState } from "react";
import type { Corridor } from "./corridor";
import { startMock } from "./mock";
import type { Action } from "./store";
import { parseBusEvent } from "./types";

export type LinkStatus = "mock" | "connecting" | "live" | "retrying";

const BACKOFF_MS = [1000, 2000, 5000, 10000];

export function useKohraFeed(
  dispatch: (a: Action) => void,
  opts: { wsUrl: string; mock: boolean; corridor: Corridor | null },
): { status: LinkStatus; retryInS: number } {
  const [status, setStatus] = useState<LinkStatus>(opts.mock ? "mock" : "connecting");
  const [retryInS, setRetryInS] = useState(0);
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;

  // Mock mode
  useEffect(() => {
    if (!opts.mock || !opts.corridor) return;
    setStatus("mock");
    return startMock(opts.corridor, (a) => dispatchRef.current(a));
  }, [opts.mock, opts.corridor]);

  // Live mode
  useEffect(() => {
    if (opts.mock || !opts.wsUrl) return;
    let ws: WebSocket | null = null;
    let attempt = 0;
    let timer: number | undefined;
    let countdown: number | undefined;
    let closed = false;

    const connect = () => {
      setStatus("connecting");
      ws = new WebSocket(opts.wsUrl);
      ws.onopen = () => {
        attempt = 0;
        setStatus("live");
        ws?.send(JSON.stringify({ action: "join", role: "dashboard" }));
      };
      ws.onmessage = (m) => {
        let msg: any;
        try { msg = JSON.parse(m.data); } catch { return; }
        if (msg?.type === "positions" && Array.isArray(msg.vehicles)) {
          // Receipt time, not the server clock: vehicles that stop reporting are dropped by "expire".
          dispatchRef.current({ type: "positions", ts: Date.now(), vehicles: msg.vehicles });
        } else if (msg?.type === "event") {
          const event = parseBusEvent(msg.event);
          if (event) dispatchRef.current({ type: "event", event, at: Date.now() });
        }
      };
      ws.onclose = () => {
        if (closed) return;
        const wait = BACKOFF_MS[Math.min(attempt++, BACKOFF_MS.length - 1)];
        setStatus("retrying");
        setRetryInS(Math.ceil(wait / 1000));
        countdown = window.setInterval(() => setRetryInS((s) => Math.max(0, s - 1)), 1000);
        timer = window.setTimeout(() => {
          window.clearInterval(countdown);
          connect();
        }, wait);
      };
    };

    connect();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      window.clearInterval(countdown);
      ws?.close();
    };
  }, [opts.mock, opts.wsUrl]);

  // Expire old walls, stopped vehicles and resolved crashes.
  useEffect(() => {
    const t = window.setInterval(() => dispatchRef.current({ type: "expire", now: Date.now() }), 5000);
    return () => window.clearInterval(t);
  }, []);

  return { status, retryInS };
}
