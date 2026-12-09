// The company's plan and this month's use: one bar per limit, a hint under a
// limit that is used up or running low, and the plans side by side on request. There is no checkout here. A button
// asks the chat, and the server answers with Stripe's own page, which opens
// outside the chat: Checkout to start paying, the customer portal to change
// plan or cancel.
import { useState } from "react";
import { Header, mount, Note, number, dataOf, type Screen } from "./shared";

type PlanId = "free" | "pro" | "team";
interface MeterUse {
  meter: string;
  label: string;
  used: number;
  limit: number;
}
interface Notice {
  meter: string;
  level: "out" | "low";
  text: string;
}
interface Offer {
  id: PlanId;
  name: string;
  price: number;
  limits: { label: string; limit: number }[];
}
export interface PlanResult {
  plan: { id: PlanId; name: string; price: number };
  month: string;
  resets_at: string;
  meters: MeterUse[];
  notices: Notice[];
  /** Empty where plans may not be shown (a ChatGPT listing). */
  plans: Offer[];
  can_upgrade: boolean;
  is_admin: boolean;
}

const RANK: Record<PlanId, number> = { free: 0, pro: 1, team: 2 };
const NEXT: Record<PlanId, string | null> = { free: "Pro", pro: "Team", team: null };
const price = (dollars: number) => (dollars ? `$${dollars} a month` : "Free");

function Meter({ use, notice }: { use: MeterUse; notice?: Notice }) {
  const share = use.limit ? Math.min(100, Math.round((use.used / use.limit) * 100)) : 0;
  const left = Math.max(0, use.limit - use.used);
  return (
    <div className="target">
      <div className="actions">
        <span>{use.label}</span>
        <span className={left === 0 ? "change down" : "hint"}>
          {number(use.used)} of {number(use.limit)} used · {number(left)} left
        </span>
      </div>
      <svg className="bar" aria-hidden="true">
        <rect className="track" width="100%" height="100%" rx="3" />
        <rect width={`${share}%`} height="100%" rx="3" />
      </svg>
      {notice && <p className={notice.level === "out" ? "hint warn" : "hint"}>{notice.text}</p>}
    </div>
  );
}

/** The plans as small cards side by side, the current one marked. */
function Compare({ plans, current, act }: { plans: Offer[]; current: PlanId; act?: (plan: Offer) => void }) {
  return (
    <section className="plan-cards" aria-label="Plans, with monthly limits for the whole company">
      {plans.map((plan) => {
        const mine = plan.id === current;
        return (
          <div key={plan.id} className={mine ? "plan-card current" : "plan-card"}>
            <div>
              <h3>{plan.name}</h3>
              <p className="hint">${plan.price} a month</p>
            </div>
            <ul>
              {plan.limits.map((limit) => (
                <li key={limit.label}>
                  <b>{number(limit.limit)}</b> {limit.label}
                </li>
              ))}
            </ul>
            {mine ? (
              <span className="badge">Current Plan</span>
            ) : (
              act &&
              RANK[plan.id] > RANK[current] && (
                <button type="button" className="quiet" onClick={() => act(plan)}>
                  Choose {plan.name}
                </button>
              )
            )}
          </div>
        );
      })}
    </section>
  );
}

function PlanScreen({ app, result }: Screen<unknown>) {
  const data = dataOf<PlanResult>(result);
  const [asked, setAsked] = useState("");
  const [comparing, setComparing] = useState(false);
  const next = NEXT[data.plan.id];
  const paying = data.plan.id !== "free";
  const resets = new Date(data.resets_at).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
  const canAct = data.can_upgrade && data.is_admin;

  const ask = async (text: string) => {
    setAsked(text);
    await app.sendMessage({ role: "user", content: [{ type: "text", text }] });
  };

  return (
    <div className="stack">
      <Header
        title={`${data.plan.name} Plan`}
        lead={`${data.can_upgrade ? `${price(data.plan.price)} · ` : ""}counts start again on ${resets} (UTC)`}
      />
      {data.meters.map((use) => (
        <Meter key={use.meter} use={use} notice={data.notices.find((n) => n.meter === use.meter)} />
      ))}
      {comparing && data.plans.length > 0 && (
        <Compare
          plans={data.plans}
          current={data.plan.id}
          act={canAct && !asked ? (plan) => ask(`Upgrade our plan to ${plan.name}.`) : undefined}
        />
      )}
      {data.plans.length > 0 && (
        <div className="actions">
          <button type="button" className="quiet" onClick={() => setComparing(!comparing)} aria-expanded={comparing}>
            {comparing ? "Hide Plans" : "Compare Plans"}
          </button>
          {canAct && !paying && next && data.notices.length > 0 && !comparing && (
            <button type="button" disabled={Boolean(asked)} onClick={() => ask(`Upgrade our plan to ${next}.`)}>
              Upgrade to {next}
            </button>
          )}
          {canAct && paying && (
            <button
              type="button"
              disabled={Boolean(asked)}
              onClick={() => ask("Open our subscription settings so I can change or cancel our plan.")}
            >
              Manage Subscription
            </button>
          )}
        </div>
      )}
      {canAct && paying && (
        <p className="hint">Change plan, cancel, update the card or see invoices on Stripe's own page. A cancelled plan stays until the end of the paid month.</p>
      )}
      {asked && <Note>Asked in the chat. Stripe's page opens from there.</Note>}
      {data.can_upgrade && !data.is_admin && <Note>Only a company admin can change or cancel the plan.</Note>}
    </div>
  );
}

mount("stockroom-plan", (screen) => <PlanScreen {...screen} />);
