import { Router } from 'express';
import { Role } from '@prisma/client';
import { authenticate } from '../middleware/auth';
import { prisma } from '../lib/db';
import { HttpError } from '../lib/errors';
import { redis, trackingChannel } from '../lib/redis';
import { readRiderLocation } from '../services/locations';
import { estimateEtaSeconds } from '../services/eta';

const router = Router();

router.get('/:id/track', authenticate, async (req, res, next) => {
  let sub: ReturnType<typeof redis.duplicate> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  try {
    const order = await prisma.order.findUnique({
      where: { id: req.params.id }
    });

    if (!order) {
      throw new HttpError(404, 'Order not found', 'NOT_FOUND');
    }

    if (
      req.user!.role === Role.CUSTOMER &&
      order.customerId !== req.user!.sub
    ) {
      throw new HttpError(403, 'Forbidden', 'FORBIDDEN');
    }

    if (
      req.user!.role === Role.RESTAURANT &&
      order.restaurantId !== req.user!.sub
    ) {
      throw new HttpError(403, 'Forbidden', 'FORBIDDEN');
    }

    if (req.user!.role === Role.RIDER) {
      const rider = await prisma.rider.findUnique({
        where: { userId: req.user!.sub }
      });

      if (!rider || order.riderId !== rider.id) {
        throw new HttpError(403, 'Forbidden', 'FORBIDDEN');
      }
    }

    res.status(200);
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders();

    let snapshotSent = false;
    const bufferedMessages: string[] = [];

    const send = (event: string, data: unknown) => {
      if (!closed && !res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    // Subscribe before reading the snapshot so no intervening event is lost.
    sub = redis.duplicate();

    sub.on('message', (_channel, message) => {
      if (closed) return;

      if (!snapshotSent) {
        bufferedMessages.push(message);
      } else if (!res.writableEnded) {
        res.write(`event: update\ndata: ${message}\n\n`);
      }
    });

    sub.on('error', (error) => {
      console.error('Tracking Redis subscription error:', error);
    });

    await sub.subscribe(trackingChannel(order.id));

    // Read fresh state only after the subscription is active.
    const latestOrder = await prisma.order.findUnique({
      where: { id: order.id }
    });

    if (!latestOrder) {
      throw new HttpError(404, 'Order not found', 'NOT_FOUND');
    }

    const riderLocation = latestOrder.riderId
      ? await readRiderLocation(latestOrder.riderId)
      : null;

    const eta = riderLocation
      ? estimateEtaSeconds(riderLocation, {
          lat: latestOrder.dropoffLat,
          lng: latestOrder.dropoffLng
        })
      : null;

    send('snapshot', {
      order_id: latestOrder.id,
      status: latestOrder.status,
      rider_location: riderLocation,
      eta_seconds: eta
    });

    // Flush events received while the snapshot was being prepared.
    snapshotSent = true;

    for (const message of bufferedMessages) {
      if (closed || res.writableEnded) break;
      res.write(`event: update\ndata: ${message}\n\n`);
    }

    bufferedMessages.length = 0;

    heartbeat = setInterval(() => {
      if (!closed && !res.writableEnded) {
        res.write(': heartbeat\n\n');
      }
    }, 15000);

    req.on('close', () => {
      closed = true;

      if (heartbeat) clearInterval(heartbeat);
      if (sub) void sub.quit().catch(() => undefined);
    });
  } catch (error) {
    if (heartbeat) clearInterval(heartbeat);
    if (sub) void sub.quit().catch(() => undefined);

    if (res.headersSent) {
      res.end();
      return;
    }

    next(error);
  }
});

export default router;
