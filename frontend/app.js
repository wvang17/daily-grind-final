"use strict";
const config = window.SHOP_CONFIG;
// randomUUID requires HTTPS; getRandomValues also works on the first HTTP demo.
function uuid() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join("-");
}
const money = value => new Intl.NumberFormat("en-IE", {style:"currency",currency:"EUR"}).format(value / 100);
const initialProducts = [
{id:"dripper",name:"Pour-over dripper",category:"Brewing",description:"A ceramic classic for a clean, balanced cup.",priceCents:2400,stock:12,art:"dripper"},
{id:"grinder",name:"Hand grinder",category:"Grinding",description:"Freshly ground beans, wherever mornings find you.",priceCents:4900,stock:8,art:"grinder"},
{id:"kettle",name:"Gooseneck kettle",category:"Brewing",description:"A steady pour. A little more control.",priceCents:5900,stock:6,art:"kettle"},
{id:"mug",name:"Everyday mug",category:"Accessories",description:"Your daily companion in forest-green ceramic.",priceCents:1800,stock:20,art:"mug"},
{id:"scale",name:"Brew scale",category:"Accessories",description:"Find your favourite ratio, one gram at a time.",priceCents:3500,stock:5,art:"scale"},
{id:"filters",name:"Paper filters · 100 pack",category:"Accessories",description:"A fresh start for every pour-over.",priceCents:800,stock:0,art:"filters"}
];
const shapes={dripper:'<path d="M35 42h90l-23 58H58z" fill="#eee9dd" stroke="#3c5146" stroke-width="3"/><path d="M52 50l15 42m13-42v42m28-42L93 92" stroke="#c0bba8" stroke-width="3"/><path d="M30 104h100" stroke="#3c5146" stroke-width="7"/>',grinder:'<rect x="58" y="49" width="46" height="77" rx="8" fill="#b48e62"/><path d="M58 80h46" stroke="#203e30" stroke-width="5"/><path d="M81 49V30h40" fill="none" stroke="#46564c" stroke-width="6"/><rect x="113" y="22" width="21" height="15" rx="7" fill="#203e30"/>',kettle:'<path d="M54 73c-7-36 65-36 58 0" fill="none" stroke="#34473d" stroke-width="6"/><path d="M48 74h66l10 45H40z" fill="#354d41"/><path d="M48 98C20 100 34 60 17 57" fill="none" stroke="#354d41" stroke-width="9"/><path d="M64 65h32" stroke="#b08d5f" stroke-width="7"/>',mug:'<path d="M106 61h12c32 0 27 44-9 40" fill="none" stroke="#315840" stroke-width="9"/><path d="M43 50h66v62q-32 25-66 0z" fill="#315840"/><ellipse cx="76" cy="50" rx="33" ry="8" fill="#b2b9a2"/><ellipse cx="76" cy="51" rx="27" ry="5" fill="#594333"/>',scale:'<rect x="28" y="54" width="105" height="74" rx="12" fill="#34473d"/><rect x="37" y="63" width="87" height="37" rx="5" fill="#778577"/><rect x="55" y="108" width="42" height="13" rx="2" fill="#c8d7b5"/><text x="62" y="118" font-size="10" fill="#20352e">250.0</text>',filters:'<path d="M29 48h105l-52 77z" fill="#c6ac85"/><path d="M25 41h105l-52 77z" fill="#e1cba8"/><path d="M21 34h105l-52 77z" fill="#f5e5ca" stroke="#b8a17e" stroke-width="2"/>'};
let products=[],cart=new Map(),busy=false,checkoutKey=null;
const $=id=>document.getElementById(id);
function element(tag,text,className){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(className)e.className=className;return e;}
function button(text,label,action){const b=element("button",text);b.type="button";b.setAttribute("aria-label",label);b.addEventListener("click",action);return b;}
function setStatus(message,kind=""){ $("order-status").textContent=message;$("order-status").className=kind;}
function updateQuantity(id,change){if(busy)return;const p=products.find(p=>p.id===id);const quantity=(cart.get(id)||0)+change;if(quantity>p.stock){setStatus("No more stock available for this item.","error");return;}if(quantity<=0)cart.delete(id);else cart.set(id,quantity);checkoutKey=null;setStatus("");render();}
function render(){
 const grid=$("products");grid.replaceChildren();
 for(const p of products.filter(p=>$("category").value==="all"||p.category===$("category").value)){
 const article=element("article");const art=element("div",undefined,"illustration");art.innerHTML='<svg viewBox="0 0 160 160" aria-hidden="true">'+(shapes[p.art]||shapes.mug)+'</svg>';article.append(art,element("h3",p.name),element("p",p.description));
 const bottom=element("div",undefined,"product-bottom");const add=button("Add to cart","Add "+p.name+" to cart",()=>updateQuantity(p.id,1));add.disabled=busy||p.stock<=(cart.get(p.id)||0);bottom.append(element("strong",money(p.priceCents)),add);article.append(bottom,element("span",p.stock? p.stock+" available":"Sold out","stock"));grid.append(article);
 }
 const items=$("cart-items");items.replaceChildren();let total=0,count=0;
 if(!cart.size)items.append(element("p","Your next great cup starts here. Add an essential to your cart.","empty"));
 for(const [id,quantity] of cart){const p=products.find(p=>p.id===id);total+=p.priceCents*quantity;count+=quantity;const row=element("div",undefined,"cart-item"),top=element("div",undefined,"cart-item-top"),controls=element("div",undefined,"quantity");top.append(element("strong",p.name),element("span",money(p.priceCents*quantity)));const remove=button("Remove","Remove "+p.name,()=>updateQuantity(id,-quantity));remove.className="remove";const minus=button("−","Decrease "+p.name+" quantity",()=>updateQuantity(id,-1)),plus=button("+","Increase "+p.name+" quantity",()=>updateQuantity(id,1));minus.disabled=busy;plus.disabled=busy||quantity>=p.stock;remove.disabled=busy;controls.append(minus,element("span",String(quantity)),plus,remove);row.append(top,controls);items.append(row);}
 $("subtotal").textContent=money(total);$("cart-count").textContent=count;$("checkout-button").disabled=busy||!cart.size;$("checkout-button").textContent=busy?"Placing order…":"Place demo order";if(config.mode==="api"&&!busy)$("checkout-button").textContent="Place order";
}
async function request(path,options={}){const response=await fetch(config.apiBase+path,{...options,headers:{"Content-Type":"application/json",...options.headers}});let data;try{data=await response.json();}catch{throw new Error("The shop service returned an invalid response. Please try again.");}if(!response.ok)throw new Error(data.message||"The shop service is unavailable. Please try again.");return data;}
async function loadProducts(){products=config.mode==="demo"?structuredClone(initialProducts):(await request("/products")).products; if(!Array.isArray(products)||products.some(p=>typeof p.id!=="string"||typeof p.name!=="string"||!Number.isInteger(p.priceCents)||p.priceCents<0||!Number.isInteger(p.stock)||p.stock<0))throw new Error("The product catalogue could not be loaded.");}
$("category").addEventListener("change",render);
$("checkout").addEventListener("submit",async event=>{event.preventDefault();if(busy||!cart.size)return;const name=$("customer-name").value.trim();if(!name){setStatus("Please enter your name.","error");return;}busy=true;render();setStatus("");checkoutKey ||= uuid();const payload={customer:{name,email:$("customer-email").value.trim()},items:[...cart].map(([productId,quantity])=>({productId,quantity}))};
 try{let order;if(config.mode==="demo"){for(const item of payload.items){const p=products.find(p=>p.id===item.productId);if(p.stock<item.quantity)throw new Error("An item no longer has sufficient stock.");}for(const item of payload.items)products.find(p=>p.id===item.productId).stock-=item.quantity;order={orderId:"DEMO-"+uuid().slice(0,8).toUpperCase()};}else{order=await request("/orders",{method:"POST",headers:{"Idempotency-Key":checkoutKey},body:JSON.stringify(payload)});if(!order.orderId)throw new Error("Order confirmation was incomplete. Retry with the same details.");}cart.clear();checkoutKey=null;$("checkout").reset();setStatus("Thank you! Order "+order.orderId+" is confirmed."+(config.mode==="demo"?" This demo order is not saved to a server.":""),"success");if(config.mode==="api"){try{await loadProducts();}catch{$("catalogue-status").textContent="Order confirmed. Refresh the page to update stock.";}}}
 catch(error){setStatus(error.message,"error");}finally{busy=false;render();}});
$("checkout").addEventListener("input",()=>{if(!busy)checkoutKey=null;});
$("mode-label").textContent=config.mode==="demo"?"Local demo · stock resets on reload":"Coffee essentials";
loadProducts().then(render).catch(error=>{$("catalogue-status").textContent=error.message;$("catalogue-status").className="error";$("checkout-button").disabled=true;});
