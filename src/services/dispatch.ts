import { OfferStatus, OrderStatus } from '@prisma/client';
import { prisma } from '../lib/db';
import { env } from '../config/env';
import { nearestRiderIds } from './locations';
import { publishOrderEvent } from './events';

export async function dispatchOrder(orderId: string): Promise<void> {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order || order.status !== OrderStatus.READY || order.riderId) return;
  const nearby = await nearestRiderIds(order.pickupLat, order.pickupLng, env.dispatchRadiusKm, 200);
  const alreadyTried = await prisma.offer.findMany({ where: { orderId }, select: { riderId: true } });
  const tried = new Set(alreadyTried.map(x => x.riderId));
  for (const riderId of nearby) {
    if (tried.has(riderId)) continue;
    const created = await prisma.$transaction(async tx => {
      // Serialize all allocators for this order, then reserve rider capacity atomically.
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
      const current = await tx.order.findUnique({ where: { id: orderId } });
      if (!current || current.status !== OrderStatus.READY || current.riderId || current.activeOfferId) return null;
      await tx.$queryRaw`SELECT id FROM "Rider" WHERE id = ${riderId} FOR UPDATE`;
      const locked = await tx.rider.findUnique({ where: { id: riderId } });
      if (!locked || !locked.isActive || !locked.lastSeenAt || locked.lastSeenAt.getTime() < Date.now() - env.locationTtlSeconds * 1000 || locked.activeLoad >= locked.capacity) return null;
      await tx.rider.update({ where: { id: riderId }, data: { activeLoad: { increment: 1 } } });
      const offer = await tx.offer.create({ data: { orderId, riderId, expiresAt: new Date(Date.now() + env.offerTtlSeconds * 1000) } });
      await tx.order.update({ where: { id: orderId }, data: { activeOfferId: offer.id } });
      return offer;
    });
    if (!created) { const latest = await prisma.order.findUnique({ where: { id: orderId }, select: { status: true, riderId: true, activeOfferId: true } }); if (!latest || latest.status !== OrderStatus.READY || latest.riderId || latest.activeOfferId) return; continue; }
    await publishOrderEvent(orderId, 'rider.offer.created', { offerId: created.id, riderId, expiresAt: created.expiresAt.toISOString() });
    return;
  }
  await publishOrderEvent(orderId, 'dispatch.no_rider_available', { radiusKm: env.dispatchRadiusKm });
}

export async function expireOffer(offerId: string) {
  const offer = await prisma.$transaction(async tx => {
    const row = await tx.offer.findUnique({ where: { id: offerId } });
    if (!row || row.status !== OfferStatus.PENDING || row.expiresAt > new Date()) return null;
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${row.orderId} FOR UPDATE`;
    const fresh = await tx.offer.findUnique({ where: { id: offerId } });
    if (!fresh || fresh.status !== OfferStatus.PENDING || fresh.expiresAt > new Date()) return null;
    await tx.offer.update({ where: { id: offerId }, data: { status: OfferStatus.EXPIRED, respondedAt: new Date() } });
    await tx.rider.update({ where: { id: row.riderId }, data: { activeLoad: { decrement: 1 } } });
    await tx.order.updateMany({ where: { id: row.orderId, activeOfferId: offerId }, data: { activeOfferId: null } });
    return row;
  });
  if (offer) {
    await publishOrderEvent(offer.orderId, 'rider.offer.expired', { offerId });
    const { enqueueDispatch } = await import('../lib/queue');
    await enqueueDispatch(offer.orderId);
  }
}
