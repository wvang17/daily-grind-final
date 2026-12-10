import {http} from '@google-cloud/functions-framework';
import {createPool} from './db.js';
import {placeOrder} from './checkout.js';
let pool;
http('checkout', async (req,res) => {
  res.set('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).set('Allow','POST').json({message:'Use POST.'});
  try {
    if (!pool) {
      pool = createPool();
      pool.on('error', error => console.error('Database pool error', {code: error.code}));
    }
    const order = await placeOrder(pool, req.body, req.get('Idempotency-Key'));
    return res.status(order.replayed ? 200 : 201).json(order);
  } catch (error) {
    if (!error.status) console.error('checkout failed', {code:error.code || 'internal'});
    return res.status(error.status || 503).json({message:error.status ? error.message : 'Checkout is temporarily unavailable. Retry with the same checkout key.'});
  }
});
