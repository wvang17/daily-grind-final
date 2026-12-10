import {test, before, after, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {placeOrder} from '../services/checkout.js';
import {createApi} from '../services/api.js';
const url=process.env.TEST_DATABASE_URL;
if (!url) throw new Error('Set TEST_DATABASE_URL to a disposable local PostgreSQL database.');
if (!['localhost','127.0.0.1'].includes(new URL(url).hostname)) throw new Error('Tests only run against local PostgreSQL.');
const schema='test_'+randomUUID().replaceAll('-','');
const admin=new pg.Pool({connectionString:url});
const pool=new pg.Pool({connectionString:url,options:`-c search_path=${schema}`,max:10});
const payload=(items=[{productId:'dripper',quantity:1}])=>({customer:{name:'Test Customer',email:'test@example.com'},items});
before(async()=>{
 await admin.query(`CREATE SCHEMA ${schema}`);
 await pool.query(await readFile(new URL('../database/001-schema.sql',import.meta.url),'utf8'));
});
beforeEach(async()=>{
 await pool.query('TRUNCATE orders,order_items,products CASCADE');
 await pool.query(await readFile(new URL('../database/002-seed.sql',import.meta.url),'utf8'));
});
after(async()=>{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();});
test('checkout uses database prices, records items and persists reduced stock',async()=>{
 const body=payload();body.totalCents=1;body.items[0].priceCents=1;
 const order=await placeOrder(pool,body,randomUUID());
 assert.equal(order.totalCents,2400);
 assert.equal((await pool.query("SELECT stock FROM products WHERE id='dripper'")).rows[0].stock,11);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM order_items')).rows[0].n,1);
});
test('concurrent same-key requests create one order and decrement stock once',async()=>{
 const key=randomUUID();const orders=await Promise.all(Array.from({length:6},(_,i)=>placeOrder(pool,payload(),i%2?key.toUpperCase():key)));
 assert.equal(new Set(orders.map(o=>o.orderId)).size,1);
 assert.equal(orders.filter(o=>!o.replayed).length,1);
 assert.ok(orders.every(o=>o.totalCents===2400));
 assert.equal((await pool.query("SELECT stock FROM products WHERE id='dripper'")).rows[0].stock,11);
 await assert.rejects(placeOrder(pool,payload([{productId:'dripper',quantity:2}]),key),e=>e.status===409);
});
test('two independent buyers competing for last item: exactly one succeeds',async()=>{
 await pool.query("UPDATE products SET stock=1 WHERE id='grinder'");
 const results=await Promise.allSettled([1,2].map(()=>placeOrder(pool,payload([{productId:'grinder',quantity:1}]),randomUUID())));
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
 assert.equal((await pool.query("SELECT stock FROM products WHERE id='grinder'")).rows[0].stock,0);
});
test('multi-product failure rolls back all stock and creates no order',async()=>{
 await assert.rejects(placeOrder(pool,payload([{productId:'dripper',quantity:1},{productId:'filters',quantity:1}]),randomUUID()),e=>e.status===409);
 assert.equal((await pool.query("SELECT stock FROM products WHERE id='dripper'")).rows[0].stock,12);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM orders')).rows[0].n,0);
});
test('invalid quantities, duplicate and unknown product IDs are rejected',async()=>{
 for(const items of [[{productId:'dripper',quantity:-1}],[{productId:'dripper',quantity:1},{productId:'dripper',quantity:1}],[{productId:'missing',quantity:1}]]){
  await assert.rejects(placeOrder(pool,payload(items),randomUUID()),e=>e.status===400);
 }
});
test('database constraints reject negative stock and orphan order items',async()=>{
 await assert.rejects(pool.query("UPDATE products SET stock=-1 WHERE id='mug'"),e=>e.code==='23514');
 await assert.rejects(pool.query("INSERT INTO order_items VALUES($1,'mug','Mug',1,1800)",[randomUUID()]),e=>e.code==='23503');
});
test('API catalogue and readiness use SQL; invalid checkout is rejected before calling function',async()=>{
 const server=createApi({pool,checkoutUrl:'http://127.0.0.1:1',localCheckout:true});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try {
  const base=`http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(base+'/readyz')).status,200);
  const {products}=await (await fetch(base+'/api/products')).json();assert.equal(products.length,6);assert.equal(products[0].priceCents,2400);
  const response=await fetch(base+'/api/orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload())});assert.equal(response.status,400);
  assert.equal((await fetch(base+'/api/orders')).status,404);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
