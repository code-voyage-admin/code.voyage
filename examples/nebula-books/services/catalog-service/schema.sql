CREATE TABLE authors (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  country CHAR(2)
);
CREATE TABLE books (
  id UUID PRIMARY KEY,
  isbn TEXT NOT NULL,
  title TEXT NOT NULL,
  author_id UUID REFERENCES authors(id),
  price BIGINT NOT NULL,
  currency CHAR(3) NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
