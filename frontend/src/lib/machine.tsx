/**
 * The paired machine for every app page: its record, its owner, and the phone gateway (simulated
 * sensor → detector → sync). Created once in the app shell, so the sensor keeps running while the
 * owner moves between pages.
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { api, session, type Machine, type Owner } from "./api";
import { useCloud, type Cloud } from "./cloud";
import { Gateway, type GatewayState } from "./gateway";

interface MachineCtx {
  machine: Machine | null;
  owner: Owner | null;
  gw: Gateway | null;
  state: GatewayState | null;
  error: string | null;
  paired: boolean;
  cloud: Cloud;
}

const Ctx = createContext<MachineCtx>(null as unknown as MachineCtx);

export function MachineProvider({ children }: { children: ReactNode }) {
  const ids = session.get();
  const [params, setParams] = useSearchParams();
  const [machine, setMachine] = useState<Machine | null>(null);
  const [owner, setOwner] = useState<Owner | null>(null);
  const [state, setState] = useState<GatewayState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const gwRef = useRef<Gateway | null>(null);
  const cloud = useCloud(ids?.machineId ?? null, ids?.ownerId ?? null);

  useEffect(() => {
    if (!ids) return;
    let gw: Gateway | null = null;
    let unsub = () => {};
    let cancelled = false; // StrictMode runs effects twice; ignore the stale request
    // decisions are sent from this device's own number; the API only returns its last 4 digits
    api.getOwner(ids.ownerId).then((o) => !cancelled && setOwner({ ...o, phone: ids.phone ?? o.phone })).catch(() => {});
    api.getMachine(ids.machineId).then((m) => {
      if (cancelled) return;
      setMachine(m);
      gw = new Gateway(m.id, m.motor_rpm ?? 2880, 1000);
      gwRef.current = gw;
      unsub = gw.subscribe(setState);
      if (params.get("start") === "baseline" || m.state === "setup") {
        void gw.startBaseline();
        setParams({}, { replace: true });
      } else if (!gw.resume()) {
        void gw.startBaseline(); // no baseline on this device (new browser, or cleared): learn it again
      }
    }).catch((e) => !cancelled && setError((e as Error).message));
    return () => {
      cancelled = true;
      unsub();
      gw?.dispose();
      gwRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids?.machineId]);

  return (
    <Ctx.Provider value={{ machine, owner, gw: gwRef.current, state, error, paired: ids != null, cloud }}>
      {children}
    </Ctx.Provider>
  );
}

export const useMachine = () => useContext(Ctx);
