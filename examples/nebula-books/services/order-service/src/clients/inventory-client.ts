import axios from 'axios';
export interface ReserveRequest { bookId: string; quantity: number; }
export interface ReserveResult { ok: boolean; reservationId: string; }
const client = axios.create({ baseURL: process.env.INVENTORY_SERVICE_URL, timeout: Number(process.env.ORDER_TIMEOUT_MS ?? 3000) });
export class InventoryClient {
  async reserve(req: ReserveRequest): Promise<ReserveResult> {
    if (process.env.RESERVE_STOCK === 'false') return { ok: true, reservationId: 'skip' };
    const { data } = await client.post<ReserveResult>('/stock/reserve', req);
    return data;
  }
}
