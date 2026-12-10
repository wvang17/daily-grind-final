import {createHash, randomUUID} from 'node:crypto';
import {ShopError, validateCheckout} from './validation.js';

// Called only by the checkout function. The API never changes inventory.
export async function placeOrder(pool, body, key) {
  const input = validateCheckout(body, key);
  key = key.toLowerCase();
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Same-key requests serialize, including across function instances.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
    const previous = await client.query('SELECT id, request_hash, total_cents FROM orders WHERE idempotency_key = $1', [key]);
    if (previous.rowCount) {
      const order = previous.rows[0];
      if (order.request_hash !== hash) throw new ShopError(409, 'This checkout key was already used for different order details.');
      await client.query('COMMIT');
      return {orderId: order.id, totalCents: Number(order.total_cents), currency: 'EUR', replayed: true};
    }
    const ids = input.items.map(i => i.productId);
    // Consistent lock order prevents deadlocks between overlapping carts.
    const result = await client.query('SELECT id, name, price_cents, stock FROM products WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE', [ids]);
    const products = new Map(result.rows.map(p => [p.id,p]));
    let total = 0;
    for (const item of input.items) {
      const product = products.get(item.productId);
      if (!product) throw new ShopError(400, 'A product in your cart does not exist.');
      if (product.stock < item.quantity) throw new ShopError(409, `Insufficient stock for ${product.name}.`);
      total += product.price_cents * item.quantity;
    }
    const id = randomUUID();
    await client.query('INSERT INTO orders (id, idempotency_key, request_hash, customer_name, customer_email, total_cents) VALUES ($1,$2,$3,$4,$5,$6)',
      [id,key,hash,input.customer.name,input.customer.email,total]);
    for (const item of input.items) {
      const product = products.get(item.productId);
      await client.query('UPDATE products SET stock = stock - $2 WHERE id = $1', [item.productId,item.quantity]);
      await client.query('INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price_cents) VALUES ($1,$2,$3,$4,$5)',
        [id,item.productId,product.name,item.quantity,product.price_cents]);
    }
    await client.query('COMMIT');
    return {orderId: id, totalCents: total, currency: 'EUR', replayed: false};
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}
