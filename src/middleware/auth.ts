import { Request, Response, NextFunction } from 'express';
import { Role } from '@prisma/client';
import { verifyToken, TokenUser } from '../lib/auth';
import { HttpError } from '../lib/errors';
declare global { namespace Express { interface Request { user?: TokenUser } } }
export function authenticate(req: Request, _res: Response, next: NextFunction) {
  try { const h = req.header('authorization'); if (!h?.startsWith('Bearer ')) throw new HttpError(401,'Bearer token required','UNAUTHORIZED'); req.user = verifyToken(h.slice(7)); next(); }
  catch (e) { next(e instanceof HttpError ? e : new HttpError(401,'Invalid or expired token','UNAUTHORIZED')); }
}
export const allow = (...roles: Role[]) => (req: Request,_res: Response,next: NextFunction) => { if (!req.user || !roles.includes(req.user.role)) return next(new HttpError(403,'Insufficient role','FORBIDDEN')); next(); };
