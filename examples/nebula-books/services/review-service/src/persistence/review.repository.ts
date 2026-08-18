import { Pool } from 'pg';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
export class ReviewRepository {
  async save(r: any) { await pool.query('INSERT INTO reviews (id, book_id, customer_id, rating, body) VALUES ($1,$2,$3,$4,$5)', [r.id, r.bookId, r.customerId, r.rating, r.body]); }
  async forBook(bookId: string) { const { rows } = await pool.query('SELECT * FROM reviews WHERE book_id = $1', [bookId]); return rows; }
}
