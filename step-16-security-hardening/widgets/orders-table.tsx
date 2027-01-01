import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

interface Order {
  orderId: string;
  orderDate: string;
  customer: string;
  itemCount: number;
  total: string;
}

function OrdersTable() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [app, setApp] = useState<App | null>(null);

  useEffect(() => {
    const instance = new App({ name: "OrdersTable", version: "1.0.0" }, {});
    // Host -> widget: whatever the tool returned, scoped to the signed-in company.
    instance.ontoolresult = (params) => {
      const result = params as unknown as {
        structuredContent?: { orders?: Order[]; nextCursor?: string | null };
        content?: Array<{ text?: string }>;
      };
      const data = result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? "{}");
      setOrders(data.orders ?? []);
      setCursor(data.nextCursor ?? null);
    };
    instance.onhostcontextchanged = (ctx) => {
      document.documentElement.dataset.theme = ctx?.theme ?? "";
    };
    setApp(instance);
    void instance.connect().then(() => {
      const theme = instance.getHostContext()?.theme;
      if (theme) document.documentElement.dataset.theme = theme;
    });
  }, []);

  async function nextPage() {
    if (!app || !cursor) return;
    const result = await app.callServerTool({
      name: "list_orders",
      arguments: { cursor, limit: 10 },
    });
    const data = result.structuredContent as { orders?: Order[]; nextCursor?: string | null } | undefined;
    if (data?.orders) setOrders((current) => [...current, ...data.orders!]);
    setCursor(data?.nextCursor ?? null);
  }

  return (
    <section>
      <h2>Orders</h2>
      {orders.length === 0 ? <p>No orders on this page.</p> : (
        <table>
          <thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>Items</th><th>Total</th></tr></thead>
          <tbody>
            {orders.map((order) => (
              <tr key={order.orderId}>
                <td>{order.orderId}</td>
                <td>{order.orderDate}</td>
                <td>{order.customer}</td>
                <td>{order.itemCount}</td>
                <td>{order.total}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {cursor && <button onClick={() => void nextPage()}>Next page</button>}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(<OrdersTable />);
