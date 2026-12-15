/** While the machine's normal is being learned: pause (motor stopped, sensor moved…), resume, or start over.
 *  Pause stops every input, including the Bluetooth sensor, so no reading is learned while paused. */
import { Pause, Play, RotateCcw } from "lucide-react";
import type { Gateway, GatewayState } from "../lib/gateway";

export default function LearningControls({ gw, state }: { gw: Gateway; state: GatewayState }) {
  if (state.phase !== "baseline") return null;
  return (
    <div className="learning-controls">
      {state.running ? (
        <button className="btn btn-ghost" onClick={() => gw.stopReadings()}
          title="Stop the motor or move the sensor? Pause first, so those readings are not learned as normal">
          <Pause size={15} /> Pause learning
        </button>
      ) : (
        <button className="btn btn-primary" onClick={() => gw.resumeReadings()}><Play size={15} /> Resume learning</button>
      )}
      <button className="btn btn-ghost" onClick={() => { if (window.confirm("Learn this machine again? The old normal is replaced.")) void gw.startBaseline(); }}
        title="Forget what was learned so far and start again from 0">
        <RotateCcw size={15} /> Start again
      </button>
      {!state.running && <p className="small muted">Paused: readings are not being learned. Resume when the motor runs normally again.</p>}
    </div>
  );
}
