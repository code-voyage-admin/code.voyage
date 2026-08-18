import { Pool } from 'pg';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
export class OrderRepository {
  async save(o: any, shipping: number) {
    await pool.query('INSERT INTO orders (id, customer_id, book_id, quantity, amount, currency, status) VALUES ($1,$2,$3,$4,$5,$6,$7)', [o.id, o.customerId, o.bookId, o.quantity, o.amount, o.currency, o.status]);
    await pool.query('INSERT INTO order_lines (id, order_id, book_id, quantity) VALUES (gen_random_uuid(), $1, $2, $3)', [o.id, o.bookId, o.quantity]);
    void shipping;
  }
  async findById(id: string) { const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [id]); return rows[0]; }
  async list() { const { rows } = await pool.query('SELECT o.*, c.email FROM orders o JOIN customers c ON c.id = o.customer_id ORDER BY created_at DESC LIMIT 100'); return rows; }
  async updateStatus(id: string, status: string) { await pool.query('UPDATE orders SET status = $2 WHERE id = $1', [id, status]); }
  async saveReturn(r: any) { await pool.query('INSERT INTO returns (id, order_id, reason, status) VALUES ($1,$2,$3,$4)', [r.id, r.orderId, r.reason, r.status]); }
}
