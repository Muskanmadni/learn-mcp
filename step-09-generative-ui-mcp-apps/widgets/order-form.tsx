import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

function OrderForm() {
  const [app, setApp] = useState<App | null>(null);
  const [customer, setCustomer] = useState("Karachi Foods");
  const [product, setProduct] = useState("Widget A");
  const [quantity, setQuantity] = useState(1);
  const [message, setMessage] = useState("");

  useEffect(() => {
    const instance = new App({ name: "OrderForm", version: "1.0.0" }, {});
    instance.onhostcontextchanged = (ctx) => {
      document.documentElement.dataset.theme = ctx?.theme ?? "";
    };
    setApp(instance);
    void instance.connect().then(() => {
      const theme = instance.getHostContext()?.theme;
      if (theme) document.documentElement.dataset.theme = theme;
    });
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!app) return;
    setMessage("Saving…");
    // The call goes through the host, as the signed-in user; the server
    // re-checks role and company. No token or org id is in the widget.
    const result = await app.callServerTool({
      name: "create_order",
      arguments: {
        customerName: customer,
        items: [{ productName: product, quantity }],
      },
    });
    setMessage(
      result.isError
        ? `Not saved: ${result.content.map((item) => ("text" in item ? item.text : "")).join(" ")}`
        : `Saved order. ${result.content.map((item) => ("text" in item ? item.text : "")).join(" ")}`
    );
  }

  return (
    <form onSubmit={(event) => void submit(event)}>
      <h2>New order</h2>
      <label>Customer<input value={customer} onChange={(e) => setCustomer(e.target.value)} required /></label>
      <label>Product<input value={product} onChange={(e) => setProduct(e.target.value)} required /></label>
      <label>Quantity<input type="number" min={1} max={1000} value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} /></label>
      <button type="submit">Create order</button>
      {message && <p role="status">{message}</p>}
    </form>
  );
}

createRoot(document.getElementById("root")!).render(<OrderForm />);
