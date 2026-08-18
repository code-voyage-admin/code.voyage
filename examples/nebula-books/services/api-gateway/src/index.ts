import express from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { authenticate } from './auth.js';

const app = express();
app.use(authenticate);
app.use('/api/books', createProxyMiddleware({ target: process.env.CATALOG_SERVICE_URL, changeOrigin: true }));
app.use('/api/orders', createProxyMiddleware({ target: process.env.ORDER_SERVICE_URL, changeOrigin: true }));
app.use('/api/reviews', createProxyMiddleware({ target: process.env.REVIEW_SERVICE_URL, changeOrigin: true }));
app.get('/health', (_req, res) => res.json({ ok: true }));
app.listen(process.env.PORT ?? 8080);
