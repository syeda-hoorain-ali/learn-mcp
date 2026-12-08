// Progress through a job's stages: the ones done are filled, the current one is
// marked. Used by the report and the import screens.
export function Stages({ stages, done }: { stages: string[]; done: number }) {
  return (
    <ol className="stages" aria-label="Progress" style={{ gridTemplateColumns: `repeat(${stages.length}, 1fr)` }}>
      {stages.map((stage, index) => (
        <li key={stage} className={index < done ? "done" : ""} aria-current={index === done ? "step" : undefined}>
          {stage}
        </li>
      ))}
    </ol>
  );
}
