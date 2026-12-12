/** A failed server call, said calmly: an outage is a grey "offline" note (red is kept for real machine faults);
 * anything else the server refused is shown as an error. */
import { CloudOff } from "lucide-react";
import { SERVER_DOWN } from "../lib/api";

export default function ServerNote({ error }: { error: string | null }) {
  if (!error) return null;
  if (error === SERVER_DOWN) {
    return <p className="offline-note small" role="status"><CloudOff size={16} aria-hidden /> {error}</p>;
  }
  return <p className="error small" role="alert">{error}</p>;
}
