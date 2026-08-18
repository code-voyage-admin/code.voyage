import { Client } from '@elastic/elasticsearch';
import { newId } from '@nebula/shared';
const es = new Client({ node: process.env.ELASTIC_URL });
export class SearchIndex {
  async indexPopularity(order: { id: string; bookId: string; quantity: number }) {
    await es.index({ index: 'books', id: order.bookId, document: { popularity: order.quantity, lastOrder: order.id, docId: newId('doc') } });
  }
}
