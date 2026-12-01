import { useState, type ReactNode } from "react";
import { BarChart3, Table2 } from "lucide-react";
import { cx } from "@/lib/format";

/** Chart colours: semantic and distinct; red is not used for data series. */
export const CHART = {
  primary: "rgb(96 165 250)", // info
  secondary: "rgb(74 222 128)", // success
  tertiary: "rgb(251 191 36)", // warning
  quaternary: "rgb(180 180 190)", // text-secondary
  grid: "rgb(48 48 56)",
  axis: "rgb(146 146 158)",
  tooltipBg: "rgb(28 28 33)",
};

export const tooltipStyle = {
  contentStyle: { background: CHART.tooltipBg, border: `1px solid ${CHART.grid}`, borderRadius: 8, fontSize: 12 },
  labelStyle: { color: "rgb(250 250 250)", fontWeight: 600 },
  itemStyle: { color: "rgb(180 180 190)" },
};

export interface Column<R> {
  key: string;
  header: string;
  render: (row: R) => ReactNode;
  numeric?: boolean;
}

/** Wraps a chart with a toggle to an accessible data table (PRD §3: charts with table alternatives). */
export function ChartFrame<R>({ caption, chart, rows, columns, height = 260 }: { caption: string; chart: ReactNode; rows: R[]; columns: Column<R>[]; height?: number }) {
  const [table, setTable] = useState(false);
  return (
    <figure className="min-w-0">
      <div className="mb-2 flex justify-end">
        <button
          type="button"
          onClick={() => setTable((t) => !t)}
          aria-pressed={table}
          className="inline-flex h-8 items-center gap-1.5 rounded-control px-2.5 text-xs font-semibold text-text-muted hover:bg-surface-raised hover:text-text"
        >
          {table ? <BarChart3 className="h-3.5 w-3.5" aria-hidden /> : <Table2 className="h-3.5 w-3.5" aria-hidden />}
          {table ? "View chart" : "View as table"}
        </button>
      </div>
      {table ? (
        <div className="max-h-[320px] overflow-auto">
          <table className="table-base">
            <caption className="sr-only">{caption}</caption>
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c.key} scope="col" className={cx(c.numeric && "text-right")}>
                    {c.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  {columns.map((c) => (
                    <td key={c.key} className={cx(c.numeric && "text-right font-mono tabular")}>
                      {c.render(r)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ height }} role="img" aria-label={`${caption}. Use "View as table" for the data.`}>
          {chart}
        </div>
      )}
      <figcaption className="sr-only">{caption}</figcaption>
    </figure>
  );
}
