// What every screen needs: connecting to the chat app, receiving the tool's
// input and result, following the app's light or dark theme, and calling tools.
// Only standard MCP Apps APIs, so the same file works in Claude and ChatGPT.
import { useApp, type App } from "@modelcontextprotocol/ext-apps/react";
import { StrictMode, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

export interface ToolResult {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: unknown;
}

export const textOf = (result: ToolResult) =>
  result.content?.find((part) => part.type === "text")?.text ?? "Something went wrong.";

/** The result's data, or throws with the tool's own words. */
export function dataOf<Data>(result: ToolResult): Data {
  if (result.isError || !result.structuredContent) throw new Error(textOf(result));
  return result.structuredContent as Data;
}

/** Asks the chat app to run one of our server's tools, as the signed-in user. */
export async function callTool<Data>(app: App, name: string, args: Record<string, unknown>) {
  return dataOf<Data>(await app.callServerTool({ name, arguments: args }));
}

export const canCallTools = (app: App) => Boolean(app.getHostCapabilities()?.serverTools);

export const number = (value: number) => value.toLocaleString("en-US");
/** An amount. With the company's currency code (from its settings), it is shown too. */
export const money = (value: number, currency?: string) =>
  (currency ? `${currency}\u00a0` : "") +
  // In the thousands the cents are noise, so they are left off.
  value.toLocaleString("en-US", Math.abs(value) >= 1000 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** How a block shows a number: an amount, a count, or an amount in a currency. */
export type Format = "money" | "number" | { currency: string };
export const format = (value: number, as: Format) =>
  as === "number" ? number(value) : money(value, as === "money" ? undefined : as.currency);

/** For a headline figure: large amounts without the cents, so they fit a card. */
export const headline = (value: number, as: Format) =>
  as !== "number" && Math.abs(value) >= 1000
    ? (as === "money" ? "" : `${as.currency}\u00a0`) + Math.round(value).toLocaleString("en-US")
    : format(value, as);

function followTheme(theme: string | undefined) {
  if (theme !== "light" && theme !== "dark") return;
  document.documentElement.dataset.theme = theme;
}

export interface Screen<Input> {
  app: App;
  /** What the model passed to the tool. */
  input: Input;
  /** What the tool answered. */
  result: ToolResult;
}

function Connected<Input>({ name, show }: { name: string; show: (screen: Screen<Input>) => ReactNode }) {
  const [input, setInput] = useState<Input>({} as Input);
  const [result, setResult] = useState<ToolResult | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const { app, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    // Set before connecting, so nothing the host sends early is missed.
    onAppCreated: (created) => {
      created.addEventListener("toolinput", (params) => setInput((params.arguments ?? {}) as Input));
      created.addEventListener("toolresult", (params) => setResult(params as ToolResult));
      created.addEventListener("toolcancelled", () => setCancelled(true));
      created.addEventListener("hostcontextchanged", (context) => followTheme(context.theme));
    },
  });
  if (app) followTheme(app.getHostContext()?.theme);

  if (error) return <Note error>This screen couldn't connect to the chat. Use the text answer instead.</Note>;
  if (!app || !result) {
    return <Note>{cancelled ? "The request was cancelled." : "Loading…"}</Note>;
  }
  if (result.isError || !result.structuredContent) return <Note error>{textOf(result)}</Note>;
  return show({ app, input, result });
}

export function mount<Input>(name: string, show: (screen: Screen<Input>) => ReactNode) {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Connected<Input> name={name} show={show} />
    </StrictMode>,
  );
}

export function Note({ error, children }: { error?: boolean; children: ReactNode }) {
  return (
    <p className={error ? "note error" : "note"} role={error ? "alert" : "status"}>
      {children}
    </p>
  );
}

export function Header({ title, lead }: { title: string; lead?: string }) {
  return (
    <header>
      <span className="logo" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 9h18v11H3zM5 4h14l2 5H3zM10 13h4" />
        </svg>
      </span>
      <div>
        <h1>{title}</h1>
        {lead && <p className="lead">{lead}</p>}
      </div>
    </header>
  );
}

/** How a purchase order's status reads on screen. */
export const STATUS_LABELS: Record<string, string> = {
  pending_approval: "Waiting for approval",
  approved: "Approved",
  sent: "Sent, awaiting delivery",
  received: "Received",
  refused: "Refused",
  expired: "Expired",
  cancelled: "Cancelled",
  failed: "Failed",
};

