import Stripe from 'stripe';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
export class PaymentGateway {
  async charge(orderId: string, amount: number) { return stripe.paymentIntents.create({ amount, currency: 'eur', metadata: { orderId } }); }
}
