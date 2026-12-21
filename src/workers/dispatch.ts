import { Worker } from 'bullmq';
import { redis } from '../lib/redis';
import { dispatchOrder, expireOffer } from '../services/dispatch';
import { prisma } from '../lib/db';
import { dispatchQueue } from '../lib/queue';
import { env } from '../config/env';

const worker = new Worker(
  'dispatch',
  async job => {
    if (job.name === 'dispatch-ready-order') {
      return dispatchOrder(job.data.orderId);
    }

    if (job.name === 'expire-offer') {
      return expireOffer(job.data.offerId);
    }
  },
  { connection: redis, concurrency: 50 }
);

worker.on('failed', (job, err) => {
  console.error('Dispatch job failed:', job?.id, err);
});

worker.on('error', err => {
  console.error('Dispatch worker error:', err);
});

let maintenanceRunning = false;
let shuttingDown = false;

const timer = setInterval(async () => {
  if (maintenanceRunning || shuttingDown) return;

  maintenanceRunning = true;

  try {
    const expired = await prisma.offer.findMany({
      where: {
        status: 'PENDING',
        expiresAt: { lte: new Date() }
      },
      select: { id: true },
      take: 500
    });

    for (const offer of expired) {
      await dispatchQueue.add(
        'expire-offer',
        { offerId: offer.id },
        {
          jobId: `expire-${offer.id}`,
          removeOnComplete: true
        }
      );
    }

    await prisma.rider.updateMany({
      where: {
        isActive: true,
        OR: [
          { lastSeenAt: null },
          {
            lastSeenAt: {
              lt: new Date(Date.now() - env.locationTtlSeconds * 1000)
            }
          }
        ]
      },
      data: { isActive: false }
    });
  } catch (err) {
    console.error('Worker maintenance task failed:', err);
  } finally {
    maintenanceRunning = false;
  }
}, 1000);

async function shutdown() {
  if (shuttingDown) return;

  shuttingDown = true;
  clearInterval(timer);

  console.log('Shutting down dispatch worker...');

  try {
    await worker.close();
    await dispatchQueue.close();
    await prisma.$disconnect();
    console.log('Dispatch worker stopped cleanly.');
  } catch (err) {
    console.error('Worker shutdown error:', err);
    process.exitCode = 1;
  }
}

process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
