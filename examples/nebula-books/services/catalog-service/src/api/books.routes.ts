import { Router } from 'express';
import { CatalogService } from '../domain/catalog.service.js';
export const booksRouter = Router();
const service = new CatalogService();
booksRouter.get('/', async (_req, res) => res.json(await service.listBooks()));
booksRouter.post('/', async (req, res) => res.status(201).json(await service.addBook(req.body)));
booksRouter.get('/:id', async (req, res) => res.json(await service.getBook(req.params.id)));
