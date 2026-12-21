import jwt from 'jsonwebtoken';
import { Role } from '@prisma/client';
import { env } from '../config/env';
import { HttpError } from './errors';

export type TokenUser = {
  sub: string;
  role: Role;
};

export const signToken = (user: TokenUser) =>
  jwt.sign(user, env.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn']
  });

export function verifyToken(token: string): TokenUser {
  try {
    const decoded = jwt.verify(token, env.jwtSecret, {
      algorithms: ['HS256']
    });

    if (
      typeof decoded === 'string' ||
      typeof decoded.sub !== 'string' ||
      decoded.sub.length === 0 ||
      !Object.values(Role).includes(decoded.role as Role)
    ) {
      throw new Error('Invalid token payload');
    }

    return {
      sub: decoded.sub,
      role: decoded.role as Role
    };
  } catch {
    throw new HttpError(401, 'Invalid or expired token', 'UNAUTHORIZED');
  }
}
