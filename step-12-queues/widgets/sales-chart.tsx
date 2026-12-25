import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

interface Row { period: string; total: string }

function SalesChart() {
  const [rows, setRows] = useState<Row[]>([]);
  const [groupBy, setGroupBy] = useState("month");

  useEffect(() => {
    const app = new App({ name: "SalesChart", version: "1.0.0" }, {});
    app.ontoolresult = (params) => {
      const result = params as unknown as {
        structuredContent?: { rows?: Row[]; groupBy?: string };
        content?: Array<{ text?: string }>;
      };
      const data = result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? "{}");
      setRows(data.rows ?? []);
      setGroupBy(data.groupBy ?? "month");
    };
    app.onhostcontextchanged = (ctx) => {
      document.documentElement.dataset.theme = ctx?.theme ?? "";
    };
    void app.connect().then(() => {
      const theme = app.getHostContext()?.theme;
      if (theme) document.documentElement.dataset.theme = theme;
    });
  }, []);

  const max = Math.max(1, ...rows.map((row) => Number(row.total) || 0));

  return (
    <section>
      <h2>Sales by {groupBy}</h2>
      {rows.length === 0 ? <p>No totals to chart.</p> : (
        <div className="chart">
          {rows.map((row) => (
            <div className="bar-row" key={row.period}>
              <span className="label">{row.period}</span>
              <div className="bar" style={{ width: `${(Number(row.total) / max) * 100}%` }} />
              <span className="value">{row.total}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(<SalesChart />);
