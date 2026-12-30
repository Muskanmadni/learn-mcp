import { forTenant } from "./db.js";
import { currentThreshold, writeOrderEvents } from "./event-outbox.js";
import type { DraftItem } from "./user-state.js";
import type { TenantContext } from "./tenant.js";

export class OrderWriteError extends Error {
  constructor(message: string) {
    super(message);
  }
}

/** The one place that writes an order and its lines atomically into Neon. */
export async function insertOrder(
  env: Env,
  ctx: TenantContext,
  customerName: string,
  items: DraftItem[],
  orderDate?: string
): Promise<{ orderId: string; itemCount: number; total: string }> {
  const threshold = await currentThreshold(env, ctx);
  const orderDateValue = orderDate ?? new Date().toISOString().slice(0, 10);
  return forTenant(env, ctx, async (client) => {
    const customer = await client.query<{ customer_id: string }>(
      "SELECT customer_id FROM customers WHERE org_id=$1 AND lower(name)=lower($2)",
      [ctx.orgId, customerName]
    );
    if ((customer.rowCount ?? 0) === 0) throw new OrderWriteError("No such customer or product in your company.");
    if ((customer.rowCount ?? 0) > 1) throw new OrderWriteError("More than one match; give a more specific name.");
    const customerId = customer.rows[0]!.customer_id;

    const orderId = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    await client.query(
      "INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1,$2,$3,$4)",
      [ctx.orgId, orderId, customerId, orderDateValue]
    );

    let total = 0;
    for (const [index, item] of items.entries()) {
      const product = await client.query<{ product_id: string; list_price: string }>(
        "SELECT product_id, list_price::text FROM products WHERE org_id=$1 AND lower(name)=lower($2)",
        [ctx.orgId, item.productName]
      );
      if ((product.rowCount ?? 0) === 0) throw new OrderWriteError("No such customer or product in your company.");
      if ((product.rowCount ?? 0) > 1) throw new OrderWriteError("More than one match; give a more specific name.");
      const productId = product.rows[0]!.product_id;
      const unitPrice = Number(product.rows[0]!.list_price);
      total += unitPrice * item.quantity;
      await client.query(
        `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [ctx.orgId, orderId, index + 1, productId, item.quantity, unitPrice]
      );
    }
    const result = { orderId, itemCount: items.length, total: total.toFixed(2) };
    // Same transaction: if anything above threw, this outbox row rolls back too.
    await writeOrderEvents(client, ctx, result, customerName, orderDateValue, threshold);
    return result;
  });
}
