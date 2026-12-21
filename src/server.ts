import app from './app';
import { env } from './config/env';
import { prisma } from './lib/db';
import { redis } from './lib/redis';
import { dispatchQueue } from './lib/queue';

const server = app.listen(env.port, () => {
  console.log(`Tomato Live API listening on :${env.port}`);
});

let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log(`${signal} received. Shutting down API...`);

  try {
    await new Promise<void>((resolve, reject) => {
      server.close(error => {
        if (error) reject(error);
        else resolve();
      });
    });

    await dispatchQueue.close();
    await prisma.$disconnect();
    await redis.quit();

    console.log('API shut down cleanly.');
  } catch (err) {
    console.error('API shutdown error:', err);
    process.exitCode = 1;
  }
}

process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));
