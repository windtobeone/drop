import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { PeerInfo } from '../types/api';
import type { ActivePipeTask, BatchZipResult } from '../types/transfer';
import {
  MOBILE_PIPE_MAX_BYTES,
  streamPipeChunks,
  streamPipeUpload,
  triggerBlobSave,
  triggerNativeDownload,
  type PipeUploadHandle,
} from '../lib/api';
import { buildBatchZipFileName, buildZipBlob, type ZipInputEntry } from '../lib/zip';
import type { ToastVariant } from '../components/ToastStack';

export async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const idx = cursor;
        cursor += 1;
        await worker(items[idx]);
      }
    })
  );
}

export function isMobileLargeFile(peer: PeerInfo, fileSize: number): boolean {
  return (
    (peer.deviceType === 'mobile' || peer.deviceType === 'tablet') &&
    fileSize > MOBILE_PIPE_MAX_BYTES
  );
}

export function createIncomingProgressUpdater(
  taskId: string,
  setIncomingOffers: Dispatch<SetStateAction<ActivePipeTask[]>>
): (loaded: number, total: number) => void {
  let streamStartedAt = 0;
  return (loaded: number, total: number) => {
    if (streamStartedAt === 0 && loaded > 0) {
      streamStartedAt = performance.now();
    }
    const elapsedSec =
      streamStartedAt > 0 ? Math.max(0.1, (performance.now() - streamStartedAt) / 1000) : 0.1;
    const speedBps = loaded / elapsedSec;
    setIncomingOffers((prev) =>
      prev.map((x) =>
        x.id === taskId
          ? {
              ...x,
              status: 'streaming',
              bytesTransferred: Math.max(x.bytesTransferred, loaded),
              totalBytes: total || x.totalBytes,
              speedBps,
            }
          : x
      )
    );
  };
}

export function markIncomingTaskFailed(
  taskId: string,
  reason: string,
  setIncomingOffers: Dispatch<SetStateAction<ActivePipeTask[]>>
): void {
  setIncomingOffers((prev) =>
    prev.map((x) => {
      if (x.id !== taskId) return x;
      if (x.status === 'completed' || x.status === 'cancelled') return x;
      return { ...x, status: 'failed', reason, speedBps: 0 };
    })
  );
}

export function executePipeUploadPush(params: {
  pipeId: string;
  uploadUrl: string;
  pendingPipeFilesRef: MutableRefObject<Map<string, File>>;
  activePipeUploadRef: MutableRefObject<Map<string, PipeUploadHandle>>;
  setOutgoingPipes: Dispatch<SetStateAction<ActivePipeTask[]>>;
}): void {
  const { pipeId, uploadUrl, pendingPipeFilesRef, activePipeUploadRef, setOutgoingPipes } = params;
  const file = pendingPipeFilesRef.current.get(pipeId);
  if (!file) return;

  const startedAt = performance.now();
  setOutgoingPipes((prev) =>
    prev.map((task) => (task.id === pipeId ? { ...task, status: 'streaming' } : task))
  );

  const handle = streamPipeUpload(uploadUrl, file, (loaded, total) => {
    const elapsedSec = Math.max(0.1, (performance.now() - startedAt) / 1000);
    const speedBps = loaded / elapsedSec;
    setOutgoingPipes((prev) =>
      prev.map((task) =>
        task.id === pipeId
          ? {
              ...task,
              status: 'streaming',
              bytesTransferred: loaded,
              totalBytes: total || file.size,
              speedBps,
            }
          : task
      )
    );
  });

  activePipeUploadRef.current.set(pipeId, handle);
  handle.promise
    .then((res) => {
      pendingPipeFilesRef.current.delete(pipeId);
      activePipeUploadRef.current.delete(pipeId);
      setOutgoingPipes((prev) =>
        prev.map((task) =>
          task.id === pipeId
            ? { ...task, status: 'completed', bytesTransferred: res.bytesTransferred }
            : task
        )
      );
    })
    .catch((err: Error) => {
      pendingPipeFilesRef.current.delete(pipeId);
      activePipeUploadRef.current.delete(pipeId);
      setOutgoingPipes((prev) =>
        prev.map((task) => {
          if (task.id !== pipeId) return task;
          if (
            task.status === 'completed' ||
            task.status === 'rejected' ||
            task.status === 'cancelled'
          ) {
            return task;
          }
          return { ...task, status: 'failed', reason: err.message };
        })
      );
    });
}

export async function executeBatchZipDownload(params: {
  selectedTasks: ActivePipeTask[];
  batchCancelledRef: MutableRefObject<boolean>;
  activePipeDownloadRef: MutableRefObject<Map<string, { abort: () => void }>>;
  batchZipUrlRef: MutableRefObject<string | null>;
  setIncomingOffers: Dispatch<SetStateAction<ActivePipeTask[]>>;
  setBatchZip: Dispatch<SetStateAction<BatchZipResult | null>>;
  setBatchZipError: Dispatch<SetStateAction<string | null>>;
  notify: (message: string, variant?: ToastVariant) => void;
}): Promise<void> {
  const {
    selectedTasks,
    batchCancelledRef,
    activePipeDownloadRef,
    batchZipUrlRef,
    setIncomingOffers,
    setBatchZip,
    setBatchZipError,
    notify,
  } = params;

  const zipEntries: ZipInputEntry[] = [];
  let totalPackedBytes = 0;

  await runWithConcurrency(selectedTasks, 3, async (task) => {
    if (batchCancelledRef.current || !task.downloadUrl) return;
    const handle = streamPipeChunks(
      task.downloadUrl,
      task.offer.fileSize,
      createIncomingProgressUpdater(task.id, setIncomingOffers)
    );
    activePipeDownloadRef.current.set(task.id, handle);
    try {
      const res = await handle.promise;
      activePipeDownloadRef.current.delete(task.id);
      zipEntries.push({
        name: task.offer.fileName,
        chunks: res.chunks,
        size: res.bytesTransferred,
      });
      totalPackedBytes += res.bytesTransferred;
      setIncomingOffers((prev) =>
        prev.map((x) =>
          x.id === task.id
            ? { ...x, status: 'completed', bytesTransferred: res.bytesTransferred, speedBps: 0 }
            : x
        )
      );
    } catch (err) {
      activePipeDownloadRef.current.delete(task.id);
      const msg = err instanceof Error ? err.message : '直通接收失败';
      markIncomingTaskFailed(task.id, msg, setIncomingOffers);
    }
  });

  if (batchCancelledRef.current || zipEntries.length === 0) return;

  const packedCount = zipEntries.length;
  try {
    const zipBlob = buildZipBlob(zipEntries);
    const zipUrl = URL.createObjectURL(zipBlob);
    const zipFileName = buildBatchZipFileName(packedCount);
    batchZipUrlRef.current = zipUrl;
    setBatchZip({
      url: zipUrl,
      fileName: zipFileName,
      count: packedCount,
      totalBytes: totalPackedBytes,
    });
    triggerBlobSave(zipUrl, zipFileName);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '浏览器内存不足或打包异常';
    setBatchZipError(msg);
    notify(`ZIP 打包失败：${msg}`, 'destructive');
  } finally {
    zipEntries.length = 0;
  }
}

export async function executeBatchSequentialDownload(params: {
  selectedTasks: ActivePipeTask[];
  localDevice: string;
  batchCancelledRef: MutableRefObject<boolean>;
  activePipeDownloadRef: MutableRefObject<Map<string, { abort: () => void }>>;
  savedBlobUrlsRef: MutableRefObject<Map<string, string>>;
  setIncomingOffers: Dispatch<SetStateAction<ActivePipeTask[]>>;
}): Promise<void> {
  const {
    selectedTasks,
    localDevice,
    batchCancelledRef,
    activePipeDownloadRef,
    savedBlobUrlsRef,
    setIncomingOffers,
  } = params;

  const inPageTasks: ActivePipeTask[] = [];
  const nativeLargeTasks: ActivePipeTask[] = [];

  for (const task of selectedTasks) {
    const useInPageStream =
      localDevice !== 'desktop' || task.offer.fileSize <= MOBILE_PIPE_MAX_BYTES;
    if (useInPageStream) {
      inPageTasks.push(task);
    } else {
      nativeLargeTasks.push(task);
    }
  }

  // Phase 1: Stream all in-page files to local Blobs WITHOUT triggering any <a download> click.
  // Triggering a.click() mid-batch causes mobile/desktop browsers to abort the next pending fetch().
  const pendingSaves: Array<{ blobUrl: string; fileName: string }> = [];
  const concurrency = localDevice === 'desktop' ? 2 : 1;

  await runWithConcurrency(inPageTasks, concurrency, async (task) => {
    if (batchCancelledRef.current || !task.downloadUrl) return;
    const handle = streamPipeChunks(
      task.downloadUrl,
      task.offer.fileSize,
      createIncomingProgressUpdater(task.id, setIncomingOffers)
    );
    activePipeDownloadRef.current.set(task.id, handle);
    try {
      const { chunks, bytesTransferred } = await handle.promise;
      activePipeDownloadRef.current.delete(task.id);
      const blob = new Blob(chunks, { type: 'application/octet-stream' });
      const blobUrl = URL.createObjectURL(blob);
      savedBlobUrlsRef.current.set(task.id, blobUrl);
      pendingSaves.push({ blobUrl, fileName: task.offer.fileName });
      setIncomingOffers((prev) =>
        prev.map((x) =>
          x.id === task.id
            ? {
                ...x,
                status: 'completed',
                bytesTransferred,
                savedBlobUrl: blobUrl,
                speedBps: 0,
              }
            : x
        )
      );
    } catch (err) {
      activePipeDownloadRef.current.delete(task.id);
      const msg = err instanceof Error ? err.message : '直通接收失败';
      markIncomingTaskFailed(task.id, msg, setIncomingOffers);
    }
  });

  // Phase 2: All network streams for in-page files are complete; now trigger spaced local saves.
  for (let i = 0; i < pendingSaves.length; i += 1) {
    if (batchCancelledRef.current) return;
    const item = pendingSaves[i];
    triggerBlobSave(item.blobUrl, item.fileName);
    if (i < pendingSaves.length - 1 || nativeLargeTasks.length > 0) {
      await new Promise((r) => window.setTimeout(r, 350));
    }
  }

  for (let i = 0; i < nativeLargeTasks.length; i += 1) {
    if (batchCancelledRef.current) return;
    const task = nativeLargeTasks[i];
    if (!task.downloadUrl) continue;
    triggerNativeDownload(task.downloadUrl, task.offer.fileName);
    if (i < nativeLargeTasks.length - 1) {
      await new Promise((r) => window.setTimeout(r, 350));
    }
  }
}
