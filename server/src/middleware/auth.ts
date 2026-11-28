import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { PublicUser, UserRole } from '../../../shared/types';
import { taraStore } from '../config/store';

// Read JWT secret from environment with an ephemeral in-memory fallback (never hardcoded)
const JWT_SECRET =
  process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16
    ? process.env.JWT_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

export interface AuthTokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  name: string;
  callsign: string;
}

export interface AuthenticatedRequest extends Request {
  user?: PublicUser;
}

export function signAuthToken(user: PublicUser): string {
  const payload: AuthTokenPayload = {
    sub: user.id,
    email: user.email,
    role: user.role,
    name: user.name,
    callsign: user.callsign,
  };
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '12h' });
}

export function verifyAuthToken(token: string): AuthTokenPayload | null {
  try {
    return jwt.verify(token, JWT_SECRET) as AuthTokenPayload;
  } catch {
    return null;
  }
}

/**
 * Server-side JWT authentication middleware.
 * Rejects missing, malformed, expired, or deactivated accounts.
 */
export function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Missing Bearer token.' });
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  const payload = verifyAuthToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
    return;
  }

  // Handle dedicated ephemeral Demo Session token or persisted user record
  if (payload.sub === 'demo-operator-session') {
    req.user = {
      id: payload.sub,
      name: payload.name,
      email: payload.email,
      role: payload.role,
      callsign: payload.callsign,
      active: true,
      createdAt: new Date().toISOString(),
    };
    next();
    return;
  }

  const user = taraStore.getState().users.find((u) => u.id === payload.sub);
  if (!user || !user.active) {
    res.status(401).json({ error: 'Account is inactive or no longer exists.' });
    return;
  }

  const { passwordHash: _omit, ...publicUser } = user;
  req.user = publicUser;
  next();
}

/**
 * Server-side Role-Based Access Control (RBAC) enforcement middleware.
 */
export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({
        error: `Insufficient permissions. Requires role: ${allowedRoles.join(' or ')}. Current role: ${req.user.role}.`,
      });
      return;
    }
    next();
  };
}

/**
 * Lightweight in-memory rate limiter for auth endpoints.
 */
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function authRateLimit(maxRequests = 40, windowMs = 60_000) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const bucket = rateBuckets.get(ip);

    if (!bucket || now > bucket.resetAt) {
      rateBuckets.set(ip, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    if (bucket.count >= maxRequests) {
      res.status(429).json({ error: 'Too many authentication attempts. Please wait a minute.' });
      return;
    }

    bucket.count += 1;
    next();
  };
}
