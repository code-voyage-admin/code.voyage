import express from 'express';
import { ordersRouter } from './api/orders.routes.js';
import { returnsRouter } from './api/returns.routes.js';
const app = express();
app.use(express.json());
app.use('/orders', ordersRouter);
app.use('/returns', returnsRouter);
app.get('/health', (_req, res) => res.json({ ok: true }));
app.listen(Number(process.env.PORT ?? 8082));
