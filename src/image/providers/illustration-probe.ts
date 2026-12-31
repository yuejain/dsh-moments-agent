import { parentPort, workerData, Worker } from 'node:worker_threads';

// Native image codecs can block a Windows process during first-load inspection.
// Exercise the actual conversion on a short-lived thread, away from the admin server.
const probe = 'dsh-moments-illustration-probe';
if (parentPort && workerData === probe) {
  const { default: sharp } = await import('sharp');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2"/></svg>';
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const pixels = await sharp(png).ensureAlpha().raw().toBuffer();
  parentPort.postMessage(pixels.length === 16);
}

export function checkIllustrationCodec(): Promise<boolean> {
  return new Promise(resolve => {
    const worker = new Worker(new URL('./illustration-probe.js', import.meta.url), {
      workerData: probe, execArgv: [],
    });
    const timer = setTimeout(() => {
      resolve(false);
      void worker.terminate();
    }, 90_000);
    worker.once('message', result => resolve(result === true));
    worker.once('error', () => resolve(false));
    worker.once('exit', () => { clearTimeout(timer); resolve(false); });
  });
}
