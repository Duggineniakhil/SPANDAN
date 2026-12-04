import { Navigate, Route, Routes } from "react-router-dom";
import Shell from "./components/Shell";
import { MachineProvider } from "./lib/machine";
import Fleet from "./pages/Fleet";
import Home from "./pages/Home";
import MachinePage from "./pages/MachinePage";
import Messages from "./pages/Messages";
import Setup from "./pages/Setup";
import Signals from "./pages/Signals";

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/setup" element={<Setup />} />
      <Route element={<MachineProvider><Shell /></MachineProvider>}>
        <Route path="/machine" element={<MachinePage />} />
        <Route path="/messages" element={<Messages />} />
        <Route path="/signals" element={<Signals />} />
        <Route path="/fleet" element={<Fleet />} />
      </Route>
      {/* old addresses */}
      <Route path="/monitor" element={<Navigate to="/machine" replace />} />
      <Route path="/dashboard" element={<Navigate to="/fleet" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
