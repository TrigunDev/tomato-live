import Redis from 'ioredis';
import { env } from '../config/env';
export const redis = new Redis(env.redisUrl, { maxRetriesPerRequest: null, enableReadyCheck: true });
export const geoKey = 'tomato:riders:geo';
export const trackingChannel = (orderId: string) => `tomato:order:${orderId}:events`;
