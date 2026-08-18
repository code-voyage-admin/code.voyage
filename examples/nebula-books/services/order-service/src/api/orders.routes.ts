import { Router } from 'express';
import { OrderService } from '../domain/order.service.js';
export const ordersRouter = Router();
const service = new OrderService();
ordersRouter.post('/', async (req, res) => res.status(201).json(await service.placeOrder(req.body)));
ordersRouter.get('/', async (_req, res) => res.json(await service.listOrders()));
ordersRouter.get('/:id', async (req, res) => res.json(await service.getOrder(req.params.id)));
ordersRouter.post('/:id/pay', async (req, res) => res.json(await service.payOrder(req.params.id)));
