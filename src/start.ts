import { spawn, ChildProcess } from 'node:child_process';

const children: ChildProcess[] = [];

function stopAll(signal: NodeJS.Signals = 'SIGTERM') {
  for (const child of children) {
    if (child.exitCode === null && !child.killed) {
      child.kill(signal);
    }
  }
}

function start(name: string, file: string) {
  const child = spawn(process.execPath, [file], {
    stdio: 'inherit'
  });

  children.push(child);

  child.on('error', err => {
    console.error(`${name} failed to start:`, err);
    process.exitCode = 1;
    stopAll();
  });

  child.on('exit', (code, signal) => {
    console.log(`${name} exited: code=${code}, signal=${signal}`);

    if (code !== 0) {
      process.exitCode = 1;
      stopAll();
    }
  });
}

process.once('SIGTERM', () => stopAll('SIGTERM'));
process.once('SIGINT', () => stopAll('SIGINT'));

start('API', 'dist/server.js');
start('Dispatch worker', 'dist/workers/dispatch.js');
