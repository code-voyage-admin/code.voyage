import { newId, Money } from '@nebula/shared';
import { OrderRepository } from '../persistence/order.repository.js';
import { InventoryClient } from '../clients/inventory-client.js';
import { OrderEvents } from '../events/order.events.js';
import { PaymentGateway } from '../clients/payment-gateway.js';

export interface Order { id: string; customerId: string; bookId: string; quantity: number; amount: number; currency: string; status: string; }

export class OrderService {
  private repo = new OrderRepository();
  private inventory = new InventoryClient();
  private events = new OrderEvents();
  private payments = new PaymentGateway();

  async placeOrder(input: { customerId: string; bookId: string; quantity: number; amount: number; currency: string }): Promise<Order> {
    this.validateOrder(input);
    const reservation = await this.inventory.reserve({ bookId: input.bookId, quantity: input.quantity });
    if (!reservation.ok) throw new Error('out of stock');
    const shipping = this.calculateShipping({ amount: input.amount, currency: input.currency });
    const order: Order = { id: newId('ord'), ...input, status: 'PLACED' };
    await this.repo.save(order, shipping);
    await this.events.orderPlaced(order);
    return order;
  }

  async payOrder(id: string): Promise<Order> {
    const order = await this.repo.findById(id);
    await this.payments.charge(order.id, order.amount);
    order.status = 'PAID';
    await this.repo.updateStatus(id, 'PAID');
    await this.events.orderPaid(order);
    return order;
  }

  async getOrder(id: string) { return this.repo.findById(id); }
  async listOrders() { return this.repo.list(); }

  validateOrder(input: { quantity: number; currency: string }) {
    if (input.quantity <= 0) throw new Error('quantity must be positive');
    if (!/^[A-Z]{3}$/.test(input.currency)) throw new Error('bad currency');
  }
  calculateShipping(m: Money): number { return m.amount > 3000 ? 0 : 490; }
}
