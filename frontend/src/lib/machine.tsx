/**
 * The paired machine and its simulated sensor, shared by every page. Lives above the routes so the sensor keeps
 * running (and uploading) while the user moves between Machine, Signals and Messages, like the phone app would.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, api, session, type Machine, type Owner } from "./api";
import { useCloud, type Cloud } from "./cloud";
import { Gateway, type GatewayState } from "./gateway";

export interface MachineCtx {
  ids: ReturnType<typeof session.get>;
  machine: Machine | null;
  owner: Owner | null;
  gw: Gateway | null;
  state: GatewayState | null;
  error: { message: string; status: number } | null;
  /** Re-read the session (after setup) and start the sensor; baseline = learn normal vibration from scratch. */
  connect: (opts?: { baseline?: boolean }) => void;
  /** A machine is paired on this device. */
  paired: boolean;
  /** Cloud side: health, the current alert and plan, the owner's messages (polled). */
  cloud: Cloud;
}

const Ctx = createContext<MachineCtx | null>(null);

export function MachineProvider({ children }: { children: ReactNode }) {
  const [ids, setIds] = useState(session.get);
  const [machine, setMachine] = useState<Machine | null>(null);
  const [owner, setOwner] = useState<Owner | null>(null);
  const [state, setState] = useState<GatewayState | null>(null);
  const [error, setError] = useState<{ message: string; status: number } | null>(null);
  const [gw, setGw] = useState<Gateway | null>(null);
  const baselineNext = useRef(false);
  const [generation, setGeneration] = useState(0);
  const cloud = useCloud(ids?.machineId ?? null, ids?.ownerId ?? null);

  const connect = useCallback((opts?: { baseline?: boolean }) => {
    baselineNext.current = !!opts?.baseline;
    setIds(session.get());
    setGeneration((g) => g + 1);
  }, []);

  useEffect(() => {
    setMachine(null); setOwner(null); setState(null); setError(null); setGw(null);
    if (!ids) return;
    let g: Gateway | null = null;
    let unsub = () => {};
    let cancelled = false; // StrictMode runs effects twice; ignore the stale request
    // decisions are sent from this device's own number; the API only returns its last 4 digits
    api.getOwner(ids.ownerId).then((o) => !cancelled && setOwner({ ...o, phone: ids.phone ?? o.phone })).catch(() => {});
    api.getMachine(ids.machineId).then((m) => {
      if (cancelled) return;
      setMachine(m);
      g = new Gateway(m.id, m.motor_rpm ?? 2880, 1000);
      unsub = g.subscribe(setState);
      setGw(g);
      if (baselineNext.current || m.state === "setup") {
        baselineNext.current = false;
        void g.startBaseline();
      } else if (!g.resume()) {
        void g.startBaseline(); // no baseline on this device (new browser, or cleared): learn it again
      }
    }).catch((e) => !cancelled && setError({ message: (e as Error).message, status: e instanceof ApiError ? e.status : 0 }));
    return () => {
      cancelled = true;
      unsub();
      g?.dispose();
    };
  }, [ids, generation]);

  return <Ctx.Provider value={{ ids, machine, owner, gw, state, error, connect, paired: ids != null, cloud }}>{children}</Ctx.Provider>;
}

export function useMachine(): MachineCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useMachine needs <MachineProvider>");
  return c;
}
