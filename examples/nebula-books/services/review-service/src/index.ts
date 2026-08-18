import Fastify from 'fastify';
import { ReviewService } from './domain/review.service.js';
const app = Fastify();
const service = new ReviewService();
app.post('/reviews', async (req) => service.addReview(req.body as any));
app.get('/reviews/:bookId', async (req) => service.forBook((req.params as any).bookId));
app.listen({ port: Number(process.env.PORT ?? 8085), host: '0.0.0.0' });
