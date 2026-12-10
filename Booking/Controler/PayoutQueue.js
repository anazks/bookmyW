const { Queue } = require('bullmq');

const redisUrl = process.env.REDIS_URL;
const isRenderInternalHost = redisUrl && /^redis:\/\/red-[^./:]+/i.test(redisUrl) && !process.env.RENDER;

let payoutQueue;

if (!redisUrl || isRenderInternalHost) {
  console.warn(
    `[PayoutQueue] Disabled (${!redisUrl ? 'REDIS_URL not set' : 'Render internal Redis host is unreachable locally'}).`
  );
  payoutQueue = {
    add: async () => null,
  };
} else {
  const connection = { url: redisUrl };
  payoutQueue = new Queue('PayoutQueue', { connection });
  payoutQueue.on('error', (err) => {
    console.error('[PayoutQueue] Redis error:', err.message);
  });
  console.log("bullmq PayoutQueue initialized.");
}

module.exports = payoutQueue;