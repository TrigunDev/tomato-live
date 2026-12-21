import { Queue } from 'bullmq';
import { redis } from './redis';
export const dispatchQueue = new Queue('dispatch', { connection: redis });
export async function enqueueDispatch(orderId: string) {
  await dispatchQueue.add('dispatch-ready-order', { orderId }, { jobId: `dispatch-${orderId}`, attempts: 8, backoff: { type: 'exponential', delay: 500 }, removeOnComplete: { age: 60, count: 10000 }, removeOnFail: 5000 });
}

