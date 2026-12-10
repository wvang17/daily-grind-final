export class ShopError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function validateCheckout(body, key) {
  if (typeof key !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) {
    throw new ShopError(400, 'A UUID v4 Idempotency-Key header is required.');
  }
  const customer = body?.customer;
  const name = typeof customer?.name === 'string' ? customer.name.trim() : '';
  const email = typeof customer?.email === 'string' ? customer.email.trim() : '';
  if (!name || name.length > 100 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ShopError(400, 'A valid name and email are required.');
  }
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 50) {
    throw new ShopError(400, 'Provide between 1 and 50 cart items.');
  }
  const ids = new Set();
  const items = body.items.map(item => {
    if (!item || typeof item.productId !== 'string' || !/^[a-z0-9-]{1,64}$/.test(item.productId) ||
        !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 100 || ids.has(item.productId)) {
      throw new ShopError(400, 'Each product must appear once with a quantity between 1 and 100.');
    }
    ids.add(item.productId);
    return {productId: item.productId, quantity: item.quantity};
  }).sort((a,b) => a.productId.localeCompare(b.productId));
  return {customer: {name, email}, items};
}
