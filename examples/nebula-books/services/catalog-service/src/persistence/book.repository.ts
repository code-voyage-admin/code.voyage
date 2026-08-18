import { Pool } from 'pg';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
export class BookRepository {
  async save(b: any) { await pool.query('INSERT INTO books (id, isbn, title, author_id, price, currency) VALUES ($1,$2,$3,$4,$5,$6)', [b.id, b.isbn, b.title, b.authorId, b.price, b.currency]); }
  async findById(id: string) { const { rows } = await pool.query('SELECT * FROM books WHERE id = $1', [id]); return rows[0]; }
  async list() { const { rows } = await pool.query('SELECT b.*, a.name AS author FROM books b JOIN authors a ON a.id = b.author_id ORDER BY created_at DESC LIMIT 100'); return rows; }
}
