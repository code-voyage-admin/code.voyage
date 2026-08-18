import { Router } from 'express';
import { ReturnService } from '../domain/return.service.js';
export const returnsRouter = Router();
const returns = new ReturnService();
returnsRouter.post('/', async (req, res) => res.status(201).json(await returns.createReturn(req.body)));
