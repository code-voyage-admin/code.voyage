import { Kafka } from 'kafkajs';
import amqp from 'amqplib';
const kafka = new Kafka({ brokers: (process.env.KAFKA_BROKERS ?? '').split(',') });
const producer = kafka.producer();
export class OrderEvents {
  async orderPlaced(order: any) { await producer.send({ topic: 'order.placed', messages: [{ value: JSON.stringify(order) }] }); }
  async orderPaid(order: any) { await producer.send({ topic: 'order.paid', messages: [{ value: JSON.stringify(order) }] }); }
  async returnRequested(ret: any) {
    const conn = await amqp.connect(process.env.RABBITMQ_URL!);
    const channel = await conn.createChannel();
    channel.sendToQueue('notifications', Buffer.from(JSON.stringify({ type: 'return', ret })));
  }
}
