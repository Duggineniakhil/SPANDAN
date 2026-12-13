/** Everything the owner was sent (plans, reminders, bookings, alerts), in their language, newest first. */
import { motion } from "framer-motion";
import { ArrowUpRight, Inbox as InboxIcon } from "lucide-react";
import { Link } from "react-router-dom";
import MachineFrame from "../components/MachineFrame";
import { MESSAGE_LABEL, useCloud } from "../components/RepairPanel";
import type { Message, Owner } from "../lib/api";
import ServerNote from "../components/ServerNote";

export default function Messages() {
  return (
    <MachineFrame kicker="Messages · sent to the owner">
      {({ machine, owner }) => owner ? <MessageList machineId={machine.id} owner={owner} /> : <div className="loader" />}
    </MachineFrame>
  );
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
// Messages that ask the owner to act link to the Machine page, where the plan is.
const ACT = new Set(["plan_ready", "reminder"]);

function MessageList({ machineId, owner }: { machineId: string; owner: Owner }) {
  const { messages, error } = useCloud(machineId, owner.id);
  const groups: [string, Message[]][] = [];
  for (const m of messages) {
    const d = day(m.created_at);
    const last = groups[groups.length - 1];
    if (last && last[0] === d) last[1].push(m);
    else groups.push([d, [m]]);
  }

  return (
    <div className="messages-page">
      <p className="muted messages-intro">
        What {owner.name} received on WhatsApp/SMS, in their language ({owner.language.toUpperCase()}). Plans also come as a voice note.
      </p>
      <ServerNote error={error} />
      {messages.length === 0 ? (
        <div className="card messages-empty"><InboxIcon size={22} /><p>No messages yet. They appear here when the machine needs attention.</p></div>
      ) : groups.map(([d, list]) => (
        <section key={d} className="messages-day">
          <h2 className="messages-date">{d}</h2>
          <ul className="messages-list">
            {list.map((m, i) => (
              <motion.li key={m.id} className={`msg msg-${m.kind}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 8) * 0.03 }}>
                <div className="msg-meta">
                  <span className="msg-kind">{MESSAGE_LABEL[m.kind] ?? m.kind}</span>
                  <span className="msg-time">{time(m.created_at)}</span>
                </div>
                <p lang={m.lang}>{m.text}</p>
                {ACT.has(m.kind) && m.plan_id && (
                  <Link to="/machine?view=owner" className="msg-act">Open the plan <ArrowUpRight size={14} /></Link>
                )}
              </motion.li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
