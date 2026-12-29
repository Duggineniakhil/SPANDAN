/** Everything SPANDAN told the owner, newest first, in the owner's language. */
import { BellOff, CalendarCheck, CircleAlert, CircleX, Clock, MessageSquare, Wrench } from "lucide-react";
import type { ReactNode } from "react";
import { LANGUAGES } from "../lib/api";
import { messageLabel } from "../lib/cloud";
import { intlLocale, useT } from "../lib/i18n";
import { useMachine } from "../lib/machine";
import { LoadFailed, NotPaired } from "./MachinePage";

const KIND: Record<string, [ReactNode, string]> = {
  booking_confirmed: [<CalendarCheck size={20} />, "good"],
  job_done: [<Wrench size={20} />, "good"],
  reminder: [<Clock size={20} />, "warn"],
  could_not_plan: [<CircleAlert size={20} />, "warn"],
  inspection: [<CircleAlert size={20} />, "warn"],
  slot_lost: [<CircleAlert size={20} />, "warn"],
  expired: [<CircleX size={20} />, "bad"],
  rejected: [<CircleX size={20} />, ""],
  false_alarm: [<BellOff size={20} />, ""],
};

export default function Messages() {
  const { paired, error, owner, cloud } = useMachine();
  const { lang: uiLang, t } = useT();
  if (!paired) return <NotPaired />;
  if (error) return <LoadFailed error={error} />;
  const ownerLang = LANGUAGES.find((l) => l.code === owner?.language);
  const langPart = ownerLang ? t("messages.inLang", { lang: ownerLang.native }) : "";
  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <header className="page-head">
        <div>
          <h1>{t("messages.title")}</h1>
          <p className="muted">{t("messages.subtitle", { who: owner ? owner.name : t("messages.theOwner"), langPart })}</p>
        </div>
      </header>
      {cloud.messages.length === 0 ? (
        <div className="panel empty">
          <div><MessageSquare size={26} /><p>{t("messages.empty")}</p></div>
        </div>
      ) : (
        <ul className="inbox">
          {cloud.messages.map((m) => {
            const [icon, tone] = KIND[m.kind] ?? [<MessageSquare size={20} />, ""];
            return (
              <li key={m.id} className={`msg ${tone}`}>
                <span className="msg-icon">{icon}</span>
                <div>
                  <div className="msg-top">
                    <b>{messageLabel(m.kind)}</b>
                    <time className="faint small num" dateTime={m.created_at}>
                      {new Date(m.created_at).toLocaleString(intlLocale(uiLang), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}
                    </time>
                  </div>
                  <p lang={m.lang}>{m.text}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
