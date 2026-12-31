import type { RequestHandler } from 'express';

export const privateResponse: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
};
