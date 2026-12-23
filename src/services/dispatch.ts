import { OfferStatus, OrderStatus } from '@prisma/client';
import { prisma } from '../lib/db';
import { env } from '../config/env';
import { nearestRiderIds } from './locations';
import { publishOrderEvent } from './events';

function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (n: number) => (n * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

async function tryCreateBatch(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order || order.status !== OrderStatus.READY || order.paymentStatus !== 'PAID' || order.riderId || order.activeOfferId) return null;

  const candidates = await prisma.order.findMany({
    where: {
      id: { not: orderId },
      restaurantId: order.restaurantId,
      status: OrderStatus.READY,
      paymentStatus: 'PAID',
      riderId: null,
      activeOfferId: null
    },
    orderBy: { createdAt: 'asc' },
    take: 50
  });

  const nearbyRiders = await nearestRiderIds(order.pickupLat, order.pickupLng, env.dispatchRadiusKm, 200);

  for (const candidate of candidates) {
    if (distanceKm(
      { lat: order.pickupLat, lng: order.pickupLng },
      { lat: candidate.pickupLat, lng: candidate.pickupLng }
    ) > 1) continue;

    const orderIds = [orderId, candidate.id];
    const previousOffers = await prisma.offer.findMany({
      where: { orderId: { in: orderIds } },
      select: { riderId: true }
    });
    const tried = new Set(previousOffers.map(x => x.riderId));

    for (const riderId of nearbyRiders) {
      if (tried.has(riderId)) continue;

      const batch = await prisma.$transaction(async tx => {
        for (const id of [...orderIds].sort()) {
          await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${id} FOR UPDATE`;
        }

        const currentOrders = await tx.order.findMany({
          where: { id: { in: orderIds } }
        });
        if (
          currentOrders.length !== 2 ||
          currentOrders.some(o =>
            o.status !== OrderStatus.READY ||
            o.paymentStatus !== 'PAID' ||
            o.riderId ||
            o.activeOfferId
          )
        ) return null;

        await tx.$queryRaw`SELECT id FROM "Rider" WHERE id = ${riderId} FOR UPDATE`;
        const rider = await tx.rider.findUnique({ where: { id: riderId } });

        if (
          !rider ||
          !rider.isActive ||
          !rider.lastSeenAt ||
          rider.lastSeenAt.getTime() < Date.now() - env.locationTtlSeconds * 1000 ||
          rider.activeLoad + 2 > rider.capacity
        ) return null;

        const expiresAt = new Date(Date.now() + env.offerTtlSeconds * 1000);
        const dispatchBatch = await tx.dispatchBatch.create({
          data: { riderId, expiresAt }
        });

        await tx.rider.update({
          where: { id: riderId },
          data: { activeLoad: { increment: 2 } }
        });

        const offers = [];
        for (const id of orderIds) {
          const offer = await tx.offer.create({
            data: {
              orderId: id,
              riderId,
              dispatchBatchId: dispatchBatch.id,
              expiresAt
            }
          });
          await tx.order.update({
            where: { id },
            data: { activeOfferId: offer.id }
          });
          offers.push(offer);
        }

        return { batchId: dispatchBatch.id, offers };
      });

      if (batch) return batch;
    }
  }

  return null;
}

export async function dispatchOrder(orderId: string): Promise<void> {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order || order.status !== OrderStatus.READY || order.riderId || order.activeOfferId) return;

  const batch = await tryCreateBatch(orderId);
  if (batch) {
    for (const offer of batch.offers) {
      await publishOrderEvent(offer.orderId, 'rider.offer.created', {
        offerId: offer.id,
        riderId: offer.riderId,
        batchId: batch.batchId,
        expiresAt: offer.expiresAt.toISOString()
      });
    }
    return;
  }

  const nearby = await nearestRiderIds(order.pickupLat, order.pickupLng, env.dispatchRadiusKm, 200);
  const alreadyTried = await prisma.offer.findMany({ where: { orderId }, select: { riderId: true } });
  const tried = new Set(alreadyTried.map(x => x.riderId));

  for (const riderId of nearby) {
    if (tried.has(riderId)) continue;

    const created = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
      const current = await tx.order.findUnique({ where: { id: orderId } });
      if (!current || current.status !== OrderStatus.READY || current.riderId || current.activeOfferId) return null;

      await tx.$queryRaw`SELECT id FROM "Rider" WHERE id = ${riderId} FOR UPDATE`;
      const locked = await tx.rider.findUnique({ where: { id: riderId } });

      if (
        !locked ||
        !locked.isActive ||
        !locked.lastSeenAt ||
        locked.lastSeenAt.getTime() < Date.now() - env.locationTtlSeconds * 1000 ||
        locked.activeLoad >= locked.capacity
      ) return null;

      await tx.rider.update({ where: { id: riderId }, data: { activeLoad: { increment: 1 } } });
      const offer = await tx.offer.create({
        data: { orderId, riderId, expiresAt: new Date(Date.now() + env.offerTtlSeconds * 1000) }
      });
      await tx.order.update({ where: { id: orderId }, data: { activeOfferId: offer.id } });
      return offer;
    });

    if (!created) {
      const latest = await prisma.order.findUnique({
        where: { id: orderId },
        select: { status: true, riderId: true, activeOfferId: true }
      });
      if (!latest || latest.status !== OrderStatus.READY || latest.riderId || latest.activeOfferId) return;
      continue;
    }

    await publishOrderEvent(orderId, 'rider.offer.created', {
      offerId: created.id,
      riderId,
      expiresAt: created.expiresAt.toISOString()
    });
    return;
  }

  await publishOrderEvent(orderId, 'dispatch.no_rider_available', { radiusKm: env.dispatchRadiusKm });
}

export async function expireOffer(offerId: string) {
  const result = await prisma.$transaction(async tx => {
    const row = await tx.offer.findUnique({ where: { id: offerId } });
    if (!row || row.status !== OfferStatus.PENDING || row.expiresAt > new Date()) return null;

    if (row.dispatchBatchId) {
      await tx.$queryRaw`SELECT id FROM "DispatchBatch" WHERE id = ${row.dispatchBatchId} FOR UPDATE`;
      const batch = await tx.dispatchBatch.findUnique({
        where: { id: row.dispatchBatchId },
        include: { offers: true }
      });
      if (!batch) return null;

      const pending = batch.offers.filter(o =>
        o.status === OfferStatus.PENDING && o.expiresAt <= new Date()
      );
      if (!pending.length) return null;

      const orderIds = pending.map(o => o.orderId).sort();
      for (const id of orderIds) {
        await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${id} FOR UPDATE`;
      }

      const offerIds = pending.map(o => o.id);
      await tx.offer.updateMany({
        where: { id: { in: offerIds }, status: OfferStatus.PENDING },
        data: { status: OfferStatus.EXPIRED, respondedAt: new Date() }
      });

      await tx.order.updateMany({
        where: { id: { in: orderIds }, activeOfferId: { in: offerIds } },
        data: { activeOfferId: null }
      });

      await tx.rider.update({
        where: { id: batch.riderId },
        data: { activeLoad: { decrement: pending.length } }
      });

      return { batchId: batch.id, orderIds, offerIds };
    }

    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${row.orderId} FOR UPDATE`;
    const fresh = await tx.offer.findUnique({ where: { id: offerId } });
    if (!fresh || fresh.status !== OfferStatus.PENDING || fresh.expiresAt > new Date()) return null;

    await tx.offer.update({
      where: { id: offerId },
      data: { status: OfferStatus.EXPIRED, respondedAt: new Date() }
    });
    await tx.rider.update({
      where: { id: row.riderId },
      data: { activeLoad: { decrement: 1 } }
    });
    await tx.order.updateMany({
      where: { id: row.orderId, activeOfferId: offerId },
      data: { activeOfferId: null }
    });

    return { orderIds: [row.orderId], offerIds: [offerId] };
  });

  if (result) {
    for (const id of result.orderIds) {
      await publishOrderEvent(id, 'rider.offer.expired', {
        batchId: 'batchId' in result ? result.batchId : undefined
      });
    }
    const { enqueueDispatch } = await import('../lib/queue');
    for (const id of result.orderIds) {
      await enqueueDispatch(id);
    }
  }
}
