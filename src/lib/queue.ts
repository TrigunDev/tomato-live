import { Queue } from 'bullmq';
import { redis } from './redis';

export const dispatchQueue = new Queue('dispatch', { connection: redis });

export async function enqueueDispatch(orderId: string) {
  const jobId = `dispatch-${orderId}`;
  const existing = await dispatchQueue.getJob(jobId);

  if (existing) {
    const state = await existing.getState();

    if (state === 'completed' || state === 'failed') {
      await existing.remove();
    }
  }

  await dispatchQueue.add(
    'dispatch-ready-order',
    { orderId },
    {
      jobId,
      attempts: 8,
      backoff: { type: 'exponential', delay: 500 },
      removeOnComplete: true,
      removeOnFail: 5000
    }
  );
}
