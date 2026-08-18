CREATE TABLE customers (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL,
  country CHAR(2) NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE orders (
  id UUID PRIMARY KEY,
  customer_id UUID REFERENCES customers(id),
  book_id UUID NOT NULL,
  quantity INTEGER NOT NULL,
  amount BIGINT NOT NULL,
  currency CHAR(3) NOT NULL,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE order_lines (
  id UUID PRIMARY KEY,
  order_id UUID REFERENCES orders(id),
  book_id UUID NOT NULL,
  quantity INTEGER NOT NULL
);
CREATE TABLE returns (
  id UUID PRIMARY KEY,
  order_id UUID REFERENCES orders(id),
  reason TEXT,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
