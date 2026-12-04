/** Cloud side for the owner's app: health, the current alert, the owner's messages; plus wording helpers. */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type EventDetail, type Health, type Message } from "./api";

const POLL_MS = 3000;

export interface Cloud {
  health: Health | null;
  event: EventDetail | null;
  messages: Message[];
  error: string | null;
  refresh: () => Promise<void>;
}

export function useCloud(machineId: string | null, ownerId: string | null): Cloud {
  const [health, setHealth] = useState<Health | null>(null);
  const [event, setEvent] = useState<EventDetail | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [error, setError] = useState<string | null>(null);
  const lastEventId = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    if (!machineId || !ownerId) return;
    try {
      const [h, msgs] = await Promise.all([api.machineHealth(machineId), api.ownerMessages(ownerId)]);
      setHealth(h);
      setMessages(msgs);
      // Keep showing the last event after it is planned/booked, until a new one opens.
      const id = h.open_event?.id ?? lastEventId.current;
      lastEventId.current = id;
      setEvent(id ? await api.getEvent(id) : null);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [machineId, ownerId]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  return { health, event, messages, error, refresh };
}

export const OPEN_STATUSES = ["open", "diagnosed", "planned"];

export const FAULT_NAMES: Record<string, string> = {
  bearing_outer: "Bearing outer-race wear",
  bearing_inner: "Bearing inner-race wear",
  bearing_ball: "Bearing ball damage",
  imbalance: "Imbalance",
  looseness: "Loose parts",
  misalignment: "Misalignment",
  unknown: "Cause not clear yet",
};

export const MESSAGE_LABEL: Record<string, string> = {
  plan_ready: "Repair plan", reminder: "Reminder", booking_confirmed: "Booked", rejected: "Plan cancelled",
  expired: "Plan expired", slot_lost: "Slot lost", could_not_plan: "Couldn't plan", inspection: "Inspection needed",
  job_done: "Repair done", false_alarm: "False alarm",
};

export const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

/** Days → "2–5 days", or hours when short (the web demo runs ~60× faster than a mill). */
export function span(low: number, high?: number): string {
  const top = high ?? low;
  if (top < 2) {
    const h = (d: number) => Math.max(0, Math.round(d * 24 * 10) / 10);
    return high == null ? `${h(low)} hours` : `${h(low)}–${h(high)} hours`;
  }
  const r = (d: number) => Math.round(d * 10) / 10;
  return high == null ? `${r(low)} days` : `${r(low)}–${r(high)} days`;
}

export const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;
export const maskPhone = (p: string) => p.replace(/\d(?=\d{4})/g, "•");
