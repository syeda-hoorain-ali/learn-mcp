// A bulk import's progress: rows saved, failed and not yet written, and why rows
// failed. While it runs, it asks get_import_status again by itself.
import { useCallback, useEffect, useState } from "react";
import { DataTable, type Column } from "./blocks/table";
import { KpiRow } from "./blocks/kpi";
import { Stages } from "./blocks/stages";
import { callTool, canCallTools, dataOf, Header, mount, Note, number, type Screen } from "./shared";

interface Failure {
  reason: string;
  count: number;
  rows: number[];
}
interface Import {
  import_id: string;
  status: "running" | "finished" | "refused" | "stalled";
  total_rows: number;
  saved: number;
  failed: number;
  not_written: number;
  refused_reason: string | null;
  failures: Failure[];
  more_failure_reasons: number;
}
export interface ImportResult {
  import: Import | null;
}

const STAGES = ["Queued", "Saving rows", "Finished"];
const DONE = { running: 1, finished: 3 } as const;
const MAX_CHECKS = 60;

const COLUMNS: Column<Failure>[] = [
  { key: "reason", label: "Why rows failed", show: (f) => f.reason },
  { key: "count", label: "Rows", end: true, sortBy: (f) => f.count, show: (f) => number(f.count) },
  { key: "which", label: "Row numbers", show: (f) => f.rows.join(", ") + (f.count > f.rows.length ? ", …" : "") },
];

function ImportScreen({ app, result }: Screen<unknown>) {
  const [found, setFound] = useState(() => dataOf<ImportResult>(result).import);
  const [checks, setChecks] = useState(0);
  const [problem, setProblem] = useState("");
  const running = found?.status === "running";
  const live = canCallTools(app);

  const check = useCallback(async () => {
    try {
      const next = await callTool<ImportResult>(app, "get_import_status", { import_id: found?.import_id });
      setFound(next.import);
      setProblem("");
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setChecks((count) => count + 1);
    }
  }, [app, found?.import_id]);

  useEffect(() => {
    if (!live || !running || checks >= MAX_CHECKS) return;
    const timer = setTimeout(check, 3000);
    return () => clearTimeout(timer);
  }, [live, running, checks, check]);

  if (!found) return <Note>No import found: none has been started.</Note>;
  const stopped = found.status === "refused" || found.status === "stalled";

  return (
    <div className="stack">
      <Header title="Stock count import" lead={`${number(found.total_rows)} rows · ${found.status}`} />
      {!stopped && <Stages stages={STAGES} done={DONE[found.status as keyof typeof DONE]} />}
      {found.refused_reason && <Note error>{found.refused_reason}</Note>}
      {found.status === "stalled" && (
        <Note error>Nothing has changed for a while, so the rows not written were lost. Import those rows again.</Note>
      )}
      <KpiRow
        items={[
          { label: "Saved", value: found.saved, format: "number" },
          { label: "Failed", value: found.failed, format: "number" },
          { label: "Not written", value: found.not_written, format: "number" },
        ]}
      />
      {found.failures.length > 0 && (
        <DataTable label="Failed rows" columns={COLUMNS} rows={found.failures} rowKey={(f) => f.reason} />
      )}
      {found.more_failure_reasons > 0 && <p className="hint">…and {found.more_failure_reasons} more reasons.</p>}
      {found.failed > 0 && <p className="hint">Row 1 is the first row under the header. To fix failed rows, import only those rows again.</p>}
      {problem && <Note error>{problem}</Note>}
    </div>
  );
}

mount("stockroom-import-status", (screen) => <ImportScreen {...screen} />);
