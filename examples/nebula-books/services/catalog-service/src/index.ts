import express from 'express';
import { booksRouter } from './api/books.routes.js';
const app = express();
app.use(express.json());
app.use('/books', booksRouter);
app.get('/health', (_req, res) => res.json({ ok: true }));
app.listen(Number(process.env.PORT ?? 8081));
