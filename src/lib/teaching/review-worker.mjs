// Worker entry for the four-core review. The main thread splits the 80k
// sessions into four contiguous ranges and hands each worker the global
// per-segment target ranks; workers emit only shortlisted clips.
import { parentPort, workerData } from "node:worker_threads";
import { reviewRange } from "./review.mjs";

const { inputs, start, count, targets, startRanks } = workerData;
parentPort.postMessage(reviewRange(inputs, start, count, targets, startRanks));
