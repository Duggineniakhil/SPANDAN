import { afterEach, describe, expect, it, vi } from "vitest";
import { Gateway } from "./gateway";
import { MemoryReadingStore } from "./store";

afterEach(() => vi.unstubAllGlobals());

function fakeDevice(onLine: boolean) {
  const win = new EventTarget();
  const nav = { onLine };
  vi.stubGlobal("window", win);
  vi.stubGlobal("navigator", nav);
  return {
    drop() { nav.onLine = false; win.dispatchEvent(new Event("offline")); },
    back() { nav.onLine = true; win.dispatchEvent(new Event("online")); },
  };
}

describe("online state follows the device's real network", () => {
  it("goes offline and back with the phone's network", () => {
    const net = fakeDevice(true);
    const gw = new Gateway("m-net", 2880, 1000, new MemoryReadingStore());
    expect(gw.state.online).toBe(true);
    net.drop();
    expect(gw.state.online).toBe(false);
    net.back();
    expect(gw.state.online).toBe(true);
    gw.dispose();
  });

  it("starts offline on a device with no network, and the demo switch cannot fake a connection", () => {
    const net = fakeDevice(false);
    const gw = new Gateway("m-net", 2880, 1000, new MemoryReadingStore());
    expect(gw.state.online).toBe(false);
    gw.setOnline(true);
    expect(gw.state.online).toBe(false);
    net.back();
    expect(gw.state.online).toBe(true);
    gw.dispose();
  });

  it("the demo switch still forces offline while the network is up", () => {
    const net = fakeDevice(true);
    const gw = new Gateway("m-net", 2880, 1000, new MemoryReadingStore());
    gw.setOnline(false);
    net.back(); // a network event must not undo the demo's 'offline'
    expect(gw.state.online).toBe(false);
    gw.setOnline(true);
    expect(gw.state.online).toBe(true);
    gw.dispose();
  });
});
