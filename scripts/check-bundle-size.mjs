import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";

// Reports the size of the single-file build. It never fails.
//
// Owner, 2026-12-09: «ما في شيء اسمه حجم ملف، هذا يكون لا محدود» — the built
// app has no size limit. The ceiling this script used to enforce (last 30 MB
// raw / 10 MB gzip, and before that a series of feature-by-feature raises; see
// this file's git history) is gone. The figure is still printed, and the
// `Measure (pr)` CI job still shows each PR's raw/gzip change against `main`,
// so growth stays visible without blocking anything.
const bundlePath = new URL("../dist/index.html", import.meta.url);

const bundle = await readFile(bundlePath);
const gzipBytes = gzipSync(bundle, { level: 9 }).byteLength;

const formatKb = (bytes) => `${(bytes / 1024).toFixed(1)} kB`;
console.log(`Bundle: ${formatKb(bundle.byteLength)} (${formatKb(gzipBytes)} gzip) — no size limit.`);
