import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

interface StatusData {
  taskId?: string;
  status?: string;
  statusMessage?: string;
  reportId?: string;
  summary?: {
    monthly?: Array<{ month: string; revenue: string }>;
    products?: Array<{ product: string; revenue: string }>;
    customers?: Array<{ customer: string; revenue: string }>;
    orderLines?: number;
  };
}

const STAGES = ["working", "input_required", "completed"];

function TaskStatus() {
  const [data, setData] = useState<StatusData>({});

  useEffect(() => {
    const app = new App({ name: "TaskStatus", version: "1.0.0" }, {});
    const apply = (result: unknown) => {
      const res = result as {
        structuredContent?: StatusData;
        content?: Array<{ text?: string }>;
      };
      const parsed = res.structuredContent ?? {};
      setData(parsed);
    };
    app.ontoolresult = apply;
    app.onhostcontextchanged = (ctx) => {
      document.documentElement.dataset.theme = ctx?.theme ?? "";
    };
    void app.connect().then(() => {
      const theme = app.getHostContext()?.theme;
      if (theme) document.documentElement.dataset.theme = theme;
    });
  }, []);

  const status = data.status ?? "working";
  const stageIndex = status === "completed" ? 2 : status === "input_required" ? 1 : 0;
  const monthly = data.summary?.monthly ?? [];
  const max = Math.max(1, ...monthly.map((m) => Number(m.revenue) || 0));

  return (
    <section>
      <h2>Report task {data.reportId ?? ""}</h2>
      <div className="stages">
        {STAGES.map((stage, index) => (
          <span
            key={stage}
            className={`stage ${index < stageIndex ? "done" : index === stageIndex ? "active" : ""}`}
          >
            {stage.replace("_", " ")}
          </span>
        ))}
      </div>
      <p role="status">{data.statusMessage ?? status}</p>
      {monthly.length > 0 && (
        <div className="chart">
          {monthly.slice(-6).map((m) => (
            <div className="bar-row" key={m.month}>
              <span className="label">{m.month}</span>
              <div className="bar" style={{ width: `${(Number(m.revenue) / max) * 100}%` }} />
              <span className="value">{m.revenue}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(<TaskStatus />);
