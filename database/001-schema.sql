CREATE TABLE products (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{1,64}$'),
  name text NOT NULL,
  category text NOT NULL CHECK (category IN ('Brewing','Grinding','Accessories')),
  description text NOT NULL,
  price_cents integer NOT NULL CHECK (price_cents >= 0 AND price_cents <= 1000000),
  stock integer NOT NULL CHECK (stock >= 0),
  art text NOT NULL,
  display_order integer NOT NULL DEFAULT 0
);
CREATE TABLE orders (
  id uuid PRIMARY KEY,
  idempotency_key uuid NOT NULL UNIQUE,
  request_hash text NOT NULL CHECK (length(request_hash) = 64),
  customer_name varchar(100) NOT NULL,
  customer_email varchar(254) NOT NULL,
  total_cents bigint NOT NULL CHECK (total_cents >= 0),
  currency text NOT NULL DEFAULT 'EUR' CHECK (currency = 'EUR'),
  status text NOT NULL DEFAULT 'confirmed' CHECK (status = 'confirmed'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE order_items (
  order_id uuid NOT NULL REFERENCES orders(id),
  product_id text NOT NULL REFERENCES products(id),
  product_name text NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100),
  unit_price_cents integer NOT NULL CHECK (unit_price_cents >= 0),
  PRIMARY KEY (order_id, product_id)
);
CREATE INDEX order_items_product_id_idx ON order_items(product_id);
