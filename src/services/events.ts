import { redis, trackingChannel } from '../lib/redis';
import { prisma } from '../lib/db';
export async function publishOrderEvent(orderId: string, type: string, payload: Record<string, unknown>) {
  const event = { orderId, type, payload, at: new Date().toISOString() };
  await prisma.orderEvent.create({ data: { orderId, type, payload: event as any } });
  await redis.publish(trackingChannel(orderId), JSON.stringify(event));
}

export async function publishEphemeralOrderEvent(orderId: string, type: string, payload: Record<string, unknown>) { const event = { orderId, type, payload, at: new Date().toISOString() }; await redis.publish(trackingChannel(orderId), JSON.stringify(event)); }
