import { Kafka } from 'kafkajs';
import { SearchIndex } from '../index/search-index.js';
const kafka = new Kafka({ brokers: (process.env.KAFKA_BROKERS ?? '').split(',') });
export async function startOrderConsumer() {
  const consumer = kafka.consumer({ groupId: 'search' });
  await consumer.subscribe({ topics: ['order.placed', 'order.paid'] });
  const index = new SearchIndex();
  await consumer.run({ eachMessage: async ({ topic, message }) => {
    const order = JSON.parse(message.value!.toString());
    if (topic === 'order.paid') await index.indexPopularity(order);
  } });
}
