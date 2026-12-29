import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { widgetHtml } from "./widget-html.js";

const WIDGETS = [
  {
    key: "orders-table",
    name: "Orders Table",
    uri: "ui://widgets/orders-table.html",
    description: "A paged table of the signed-in company's orders.",
  },
  {
    key: "sales-chart",
    name: "Sales Chart",
    uri: "ui://widgets/sales-chart.html",
    description: "A small bar chart of sales totals by month, product or customer.",
  },
  {
    key: "order-form",
    name: "Order Form",
    uri: "ui://widgets/order-form.html",
    description: "A form that creates an order through the host as the signed-in user.",
  },
  {
    key: "task-status",
    name: "Task Status",
    uri: "ui://widgets/task-status.html",
    description: "Progress stages and the finished monthly totals for a sales report task.",
  },
];

/** Widget HTML is bundled into the Worker at build time, never fetched from a CDN. */
export function registerWidgetResources(server: McpServer): void {
  for (const widget of WIDGETS) {
    registerAppResource(
      server,
      widget.name,
      widget.uri,
      { description: widget.description },
      async (uri) => ({
        contents: [
          {
            uri: uri.toString(),
            mimeType: RESOURCE_MIME_TYPE,
            text: widgetHtml[widget.key]!,
          },
        ],
      })
    );
  }
}
