import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {GoogleAuth} from 'google-auth-library';
import {createPool} from './db.js';
import {ShopError, validateCheckout} from './validation.js';

export function createApi({pool, checkoutUrl, localCheckout = false, auth = new GoogleAuth()}) {
  if (!checkoutUrl) throw new Error('CHECKOUT_URL is required');
  const target = new URL(checkoutUrl);
  if (!localCheckout && target.protocol !== 'https:') throw new Error('Cloud checkout requires HTTPS');
  if (localCheckout && !['localhost','127.0.0.1','checkout'].includes(target.hostname)) throw new Error('Local checkout must use a local host');
  return createServer(async (req,res) => {
    const send = (status, body) => {
      res.writeHead(status, {'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(body));
    };
    try {
      const path = new URL(req.url, 'http://api.local').pathname;
      if (req.method === 'GET' && path === '/healthz') return send(200,{status:'ok'});
      if (req.method === 'GET' && path === '/readyz') { await pool.query('SELECT 1 FROM products LIMIT 1'); return send(200,{status:'ready'}); }
      if (req.method === 'GET' && path === '/api/products') {
        const {rows} = await pool.query('SELECT id, name, category, description, price_cents AS "priceCents", stock, art FROM products ORDER BY display_order, id');
        return send(200,{products:rows});
      }
      if (req.method === 'POST' && path === '/api/orders') {
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new ShopError(415,'Use application/json.');
        const chunks=[]; let size=0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 16384) throw new ShopError(413,'Checkout request is too large.');
          chunks.push(chunk);
        }
        let body;
        try { body=JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new ShopError(400,'Invalid JSON.'); }
        const key=req.headers['idempotency-key'];
        const input=validateCheckout(body,key);
        const headers={'Content-Type':'application/json','Idempotency-Key':key};
        if (!localCheckout) {
          const client = await auth.getIdTokenClient(checkoutUrl);
          const authHeaders = await client.getRequestHeaders(checkoutUrl);
          headers.Authorization = typeof authHeaders.get === 'function' ? authHeaders.get('authorization') : authHeaders.Authorization;
        }
        const response=await fetch(checkoutUrl,{method:'POST',headers,body:JSON.stringify(input),signal:AbortSignal.timeout(25000)});
        let order; try { order=await response.json(); } catch { throw new ShopError(502,'Invalid response from checkout.'); }
        if (![200,201,400,409,503].includes(response.status)) throw new ShopError(502,'Checkout service could not process the request.');
        if (response.ok && (typeof order.orderId !== 'string' || !order.orderId)) throw new ShopError(502,'Incomplete checkout response.');
        return send(response.status,response.ok ? order : {message:order.message || 'Checkout is temporarily unavailable.'});
      }
      return send(404,{message:'Endpoint not found.'});
    } catch (error) {
      if (!error.status) console.error('API request failed',{code:error.code || error.name || 'internal'});
      if (!res.headersSent) send(error.status || 503,{message:error.status ? error.message : 'Shop service temporarily unavailable. Retry checkout with the same key.'});
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pool=createPool();
  pool.on('error',error=>console.error('Database pool error',{code:error.code}));
  const server=createApi({pool,checkoutUrl:process.env.CHECKOUT_URL,localCheckout:process.env.CHECKOUT_AUTH==='local'});
  server.requestTimeout=30000;
  server.listen(Number(process.env.PORT || 8081),'0.0.0.0',()=>console.log('API listening'));
  const stop=()=>{server.close(()=>pool.end().then(()=>process.exit(0)));setTimeout(()=>process.exit(1),10000).unref();};
  process.on('SIGTERM',stop); process.on('SIGINT',stop);
}
