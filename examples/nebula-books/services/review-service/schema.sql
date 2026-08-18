CREATE TABLE reviews (id UUID PRIMARY KEY, book_id UUID NOT NULL, customer_id UUID NOT NULL, rating INTEGER NOT NULL, body TEXT, created_at TIMESTAMPTZ DEFAULT now());
