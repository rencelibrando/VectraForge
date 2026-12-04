import { monitorEventLoopDelay } from 'node:perf_hooks';

const histogram = monitorEventLoopDelay({ resolution: 20 });
histogram.enable();

export function getRuntimeMetrics() {
  const mem = process.memoryUsage();
  const toMs = (ns) => (Number.isFinite(ns) && ns >= 0 ? Number((ns / 1e6).toFixed(2)) : 0);
  return {
    eventLoopDelayMs: {
      mean: toMs(histogram.mean),
      p50: toMs(histogram.percentile(50)),
      p95: toMs(histogram.percentile(95)),
      max: toMs(histogram.max),
    },
    memoryMb: {
      rss: Number((mem.rss / (1024 * 1024)).toFixed(1)),
      heapUsed: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
      heapTotal: Number((mem.heapTotal / (1024 * 1024)).toFixed(1)),
    },
  };
}
