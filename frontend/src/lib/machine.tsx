/**
 * The paired machine and its simulated sensor, shared by every page. Lives above the routes so the sensor keeps
 * running (and uploading) while the user moves between Machine, Signals and Messages, like the phone app would.
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { ApiError, api, isMainPhone, session, type Machine, type Owner } from "./api";
import { Gateway, type GatewayState } from "./gateway";

export interface MachineCtx {
  ids: ReturnType<typeof session.get>;
  machine: Machine | null;
  owner: Owner | null;
  gw: Gateway | null;
  state: GatewayState | null;
  error: { message: string; status: number } | null;
  /** Re-read the session (after setup or joining). The sensor is not started: the Machine page's setup card does that. */
  connect: () => void;
  /** Re-read the owner's and machine's details only (after an edit): the sensor link and the session keep running. */
  refreshDetails: () => Promise<void>;
  /** Switch the page (and the simulated sensor) to another of the owner's machines. */
  switchMachine: (machineId: string) => void;
}

const Ctx = createContext<MachineCtx | null>(null);

export function MachineProvider({ children }: { children: ReactNode }) {
  const [ids, setIds] = useState(session.get);
  const [machine, setMachine] = useState<Machine | null>(null);
  const [owner, setOwner] = useState<Owner | null>(null);
  const [state, setState] = useState<GatewayState | null>(null);
  const [error, setError] = useState<{ message: string; status: number } | null>(null);
  const [gw, setGw] = useState<Gateway | null>(null);
  const [generation, setGeneration] = useState(0);

  const connect = useCallback(() => {
    setIds(session.get());
    setGeneration((g) => g + 1);
  }, []);

  const refreshDetails = useCallback(async () => {
    if (!ids) return;
    const [o, m] = await Promise.all([api.getOwner(ids.ownerId), api.getMachine(ids.machineId)]);
    setOwner({ ...o, phone: ids.phone ?? o.phone });
    setMachine(m);
  }, [ids]);

  const switchMachine = useCallback((machineId: string) => {
    session.selectMachine(machineId);
    connect();
  }, [connect]);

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
      g = new Gateway(m.id, m.motor_rpm ?? 2880, 1000, undefined, isMainPhone());
      unsub = g.subscribe(setState);
      setGw(g);
      // Goes back to the sensor chosen last time. Nothing is simulated or learned until the user chooses.
      void g.init(m.state);
    }).catch((e) => !cancelled && setError({ message: (e as Error).message, status: e instanceof ApiError ? e.status : 0 }));
    return () => {
      cancelled = true;
      unsub();
      g?.dispose();
    };
  }, [ids, generation]);

  return <Ctx.Provider value={{ ids, machine, owner, gw, state, error, connect, refreshDetails, switchMachine }}>{children}</Ctx.Provider>;
}

export function useMachine(): MachineCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useMachine needs <MachineProvider>");
  return c;
}
