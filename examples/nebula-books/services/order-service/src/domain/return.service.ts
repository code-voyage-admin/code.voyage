import { newId } from '@nebula/shared';
import { OrderRepository } from '../persistence/order.repository.js';
import { OrderEvents } from '../events/order.events.js';
export class ReturnService {
  private repo = new OrderRepository();
  private events = new OrderEvents();
  async createReturn(input: { orderId: string; reason: string }) {
    const order = await this.repo.findById(input.orderId);
    if (order.status !== 'PAID') throw new Error('only paid orders can be returned');
    const ret = { id: newId('ret'), orderId: input.orderId, reason: input.reason, status: 'REQUESTED' };
    await this.repo.saveReturn(ret);
    await this.events.returnRequested(ret);
    return ret;
  }
}
