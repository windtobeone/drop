import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type {
  PeerInfo,
  PipeClosedEvent,
  PipeCompletedEvent,
  PipeOfferEvent,
  PipeProgressEvent,
  PipeReadyEvent,
  PipeRejectedEvent,
  ServerConfigInfo,
  TransferMode,
} from '../types/api';
import type { ActivePipeTask, BatchZipResult } from '../types/transfer';
import {
  ApiError,
  MOBILE_PIPE_MAX_BYTES,
  cancelPipeSession,
  createPipeOffer,
  rejectPipeOffer,
  streamPipeDownload,
  triggerNativeDownload,
  type PipeUploadHandle,
} from '../lib/api';
import type { DropWSClient } from '../lib/ws';
import { detectLocalDeviceType } from '../lib/format';
import type { ToastVariant } from '../components/ToastStack';
import type { TempUploadOverrides } from './useTempTransfers';
import {
  createIncomingProgressUpdater,
  executeBatchSequentialDownload,
  executeBatchZipDownload,
  executePipeUploadPush,
  isMobileLargeFile,
  markIncomingTaskFailed,
} from './pipeHelpers';

interface DirectPipePlan {
  file: File;
  peer: PeerInfo;
}

interface UsePipeTransfersParams {
  room: string;
  transferMode: TransferMode;
  info: ServerConfigInfo | null;
  wsRef: MutableRefObject<DropWSClient | null>;
  selfRef: MutableRefObject<PeerInfo | null>;
  peersRef: MutableRefObject<PeerInfo[]>;
  currentRoomRef: MutableRefObject<string>;
  enqueueTempUploads: (
    files: File[],
    targetPeers?: PeerInfo[],
    overrides?: TempUploadOverrides
  ) => void;
  clearSelectedPeers: () => void;
  notify: (message: string, variant?: ToastVariant) => void;
}

export function usePipeTransfers({
  room,
  transferMode,
  info,
  wsRef,
  selfRef,
  peersRef,
  currentRoomRef,
  enqueueTempUploads,
  clearSelectedPeers,
  notify,
}: UsePipeTransfersParams) {
  const [incomingOffers, setIncomingOffers] = useState<ActivePipeTask[]>([]);
  const [activeIncomingSessionIds, setActiveIncomingSessionIds] = useState<string[] | null>(null);
  const [outgoingPipes, setOutgoingPipes] = useState<ActivePipeTask[]>([]);
  const [batchMode, setBatchMode] = useState<'zip' | 'sequential' | null>(null);
  const [batchZip, setBatchZip] = useState<BatchZipResult | null>(null);
  const [batchZipError, setBatchZipError] = useState<string | null>(null);
  const [dockHovered, setDockHovered] = useState(false);

  const pendingPipeFilesRef = useRef<Map<string, File>>(new Map());
  const earlyPipeReadyRef = useRef<Map<string, string>>(new Map());
  const activePipeUploadRef = useRef<Map<string, PipeUploadHandle>>(new Map());
  const activePipeDownloadRef = useRef<Map<string, { abort: () => void }>>(new Map());
  const savedBlobUrlsRef = useRef<Map<string, string>>(new Map());
  const outgoingDismissTimersRef = useRef<Map<string, number>>(new Map());
  const batchZipUrlRef = useRef<string | null>(null);
  const batchCancelledRef = useRef<boolean>(false);

  const revokeSavedBlob = useCallback((pipeId: string) => {
    const url = savedBlobUrlsRef.current.get(pipeId);
    if (url) {
      URL.revokeObjectURL(url);
      savedBlobUrlsRef.current.delete(pipeId);
    }
  }, []);

  const clearBatchZip = useCallback(() => {
    if (batchZipUrlRef.current) {
      URL.revokeObjectURL(batchZipUrlRef.current);
      batchZipUrlRef.current = null;
    }
    setBatchZip(null);
    setBatchZipError(null);
  }, []);

  useEffect(() => {
    const downloads = activePipeDownloadRef.current;
    const uploads = activePipeUploadRef.current;
    const blobs = savedBlobUrlsRef.current;
    const dismissTimers = outgoingDismissTimersRef.current;
    return () => {
      batchCancelledRef.current = true;
      downloads.forEach((h) => h.abort());
      downloads.clear();
      uploads.forEach((h) => h.abort());
      uploads.clear();
      blobs.forEach((url) => URL.revokeObjectURL(url));
      blobs.clear();
      dismissTimers.forEach((t) => window.clearTimeout(t));
      dismissTimers.clear();
      if (batchZipUrlRef.current) {
        URL.revokeObjectURL(batchZipUrlRef.current);
        batchZipUrlRef.current = null;
      }
    };
  }, []);

  // Auto-dismiss completed (4s) and rejected/cancelled (6s) outgoing pipe cards unless hovered.
  useEffect(() => {
    const timers = outgoingDismissTimersRef.current;
    if (dockHovered) {
      timers.forEach((t) => window.clearTimeout(t));
      timers.clear();
      return;
    }

    const activeIds = new Set(outgoingPipes.map((t) => t.id));
    timers.forEach((timerId, pipeId) => {
      if (!activeIds.has(pipeId)) {
        window.clearTimeout(timerId);
        timers.delete(pipeId);
      }
    });

    for (const task of outgoingPipes) {
      if (timers.has(task.id)) continue;
      let delayMs = 0;
      if (task.status === 'completed') {
        delayMs = 4000;
      } else if (task.status === 'rejected' || task.status === 'cancelled') {
        delayMs = 6000;
      }
      if (delayMs > 0) {
        const pipeId = task.id;
        const timerId = window.setTimeout(() => {
          timers.delete(pipeId);
          setOutgoingPipes((prev) => prev.filter((x) => x.id !== pipeId));
        }, delayMs);
        timers.set(pipeId, timerId);
      }
    }
  }, [outgoingPipes, dockHovered]);

  const startPipePush = useCallback((pipeId: string, uploadUrl: string) => {
    executePipeUploadPush({
      pipeId,
      uploadUrl,
      pendingPipeFilesRef,
      activePipeUploadRef,
      setOutgoingPipes,
    });
  }, []);

  const handlePipeEvent = useCallback(
    (type: string, rawPayload: unknown) => {
      switch (type) {
        case 'pipe_offer': {
          const ev = rawPayload as PipeOfferEvent;
          setIncomingOffers((prev) => {
            if (prev.some((x) => x.id === ev.pipe.id)) return prev;
            return [
              ...prev,
              {
                id: ev.pipe.id,
                direction: 'incoming',
                offer: ev.pipe,
                downloadUrl: ev.downloadUrl,
                status: 'waiting_accept',
                bytesTransferred: 0,
                totalBytes: ev.pipe.fileSize,
                speedBps: 0,
              },
            ];
          });
          break;
        }
        case 'pipe_ready': {
          const ev = rawPayload as PipeReadyEvent;
          if (pendingPipeFilesRef.current.has(ev.id)) {
            startPipePush(ev.id, ev.uploadUrl);
          } else {
            earlyPipeReadyRef.current.set(ev.id, ev.uploadUrl);
          }
          break;
        }
        case 'pipe_progress': {
          const ev = rawPayload as PipeProgressEvent;
          const applyProgress = (prev: ActivePipeTask[]) =>
            prev.map((task) =>
              task.id === ev.id
                ? {
                    ...task,
                    status: 'streaming' as const,
                    bytesTransferred: Math.max(task.bytesTransferred, ev.bytesTransferred),
                    totalBytes: ev.totalBytes || task.totalBytes,
                  }
                : task
            );
          setIncomingOffers(applyProgress);
          setOutgoingPipes(applyProgress);
          break;
        }
        case 'pipe_completed': {
          const ev = rawPayload as PipeCompletedEvent;
          pendingPipeFilesRef.current.delete(ev.id);
          activePipeUploadRef.current.delete(ev.id);
          if (!activePipeDownloadRef.current.has(ev.id)) {
            setIncomingOffers((prev) =>
              prev.map((task) =>
                task.id === ev.id
                  ? { ...task, status: 'completed', bytesTransferred: ev.bytesTransferred }
                  : task
              )
            );
          }
          setOutgoingPipes((prev) =>
            prev.map((task) =>
              task.id === ev.id
                ? { ...task, status: 'completed', bytesTransferred: ev.bytesTransferred }
                : task
            )
          );
          break;
        }
        case 'pipe_rejected': {
          const ev = rawPayload as PipeRejectedEvent;
          pendingPipeFilesRef.current.delete(ev.id);
          setOutgoingPipes((prev) =>
            prev.map((task) =>
              task.id === ev.id ? { ...task, status: 'rejected', reason: ev.reason } : task
            )
          );
          break;
        }
        case 'pipe_closed': {
          const ev = rawPayload as PipeClosedEvent;
          const upload = activePipeUploadRef.current.get(ev.id);
          if (upload) {
            upload.abort();
            activePipeUploadRef.current.delete(ev.id);
          }
          const download = activePipeDownloadRef.current.get(ev.id);
          if (download) {
            download.abort();
            activePipeDownloadRef.current.delete(ev.id);
          }
          pendingPipeFilesRef.current.delete(ev.id);
          const applyClosed = (prev: ActivePipeTask[]) =>
            prev.map((task) =>
              task.id === ev.id ? { ...task, status: ev.status, reason: ev.reason } : task
            );
          setIncomingOffers(applyClosed);
          setOutgoingPipes(applyClosed);
          break;
        }
      }
    },
    [startPipePush]
  );

  const pruneWaitingPipesOnReconnect = useCallback(() => {
    setIncomingOffers((prev) => prev.filter((t) => t.status !== 'waiting_accept'));
    setOutgoingPipes((prev) => {
      const kept: ActivePipeTask[] = [];
      for (const t of prev) {
        if (t.status === 'waiting_accept') {
          pendingPipeFilesRef.current.delete(t.id);
          earlyPipeReadyRef.current.delete(t.id);
        } else {
          kept.push(t);
        }
      }
      return kept;
    });
  }, []);

  const syncPeerNameInPipes = useCallback((peer: PeerInfo) => {
    setOutgoingPipes((prev) =>
      prev.map((task) =>
        task.offer.targetPeerId === peer.id && task.offer.targetPeerName !== peer.displayName
          ? { ...task, offer: { ...task.offer, targetPeerName: peer.displayName } }
          : task
      )
    );
    setIncomingOffers((prev) =>
      prev.map((task) =>
        task.offer.senderId === peer.id && task.offer.senderName !== peer.displayName
          ? { ...task, offer: { ...task.offer, senderName: peer.displayName } }
          : task
      )
    );
  }, []);

  const resetAllPipes = useCallback(() => {
    batchCancelledRef.current = true;
    activePipeDownloadRef.current.forEach((h) => h.abort());
    activePipeDownloadRef.current.clear();
    activePipeUploadRef.current.forEach((h) => h.abort());
    activePipeUploadRef.current.clear();
    pendingPipeFilesRef.current.clear();
    earlyPipeReadyRef.current.clear();
    savedBlobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    savedBlobUrlsRef.current.clear();
    outgoingDismissTimersRef.current.forEach((t) => window.clearTimeout(t));
    outgoingDismissTimersRef.current.clear();
    clearBatchZip();
    setIncomingOffers([]);
    setActiveIncomingSessionIds(null);
    setOutgoingPipes([]);
    setBatchMode(null);
  }, [clearBatchZip]);

  const dispatchDirectPipePlans = useCallback(
    async (sendRoom: string, sender: PeerInfo, plans: DirectPipePlan[]) => {
      let createdCount = 0;
      const errors: Error[] = [];

      await Promise.allSettled(
        plans.map(({ file, peer }) =>
          createPipeOffer({
            room: sendRoom,
            senderId: sender.id,
            senderName: sender.displayName,
            targetPeerId: peer.id,
            fileName: file.name,
            fileSize: file.size,
            mimeType: file.type || 'application/octet-stream',
          }).then(
            ({ pipe }) => {
              if (currentRoomRef.current !== sendRoom) return;
              pendingPipeFilesRef.current.set(pipe.id, file);
              createdCount += 1;
              const task: ActivePipeTask = {
                id: pipe.id,
                direction: 'outgoing',
                offer: pipe,
                status: 'waiting_accept',
                bytesTransferred: 0,
                totalBytes: file.size,
                speedBps: 0,
              };
              setOutgoingPipes((prev) =>
                prev.some((x) => x.id === pipe.id) ? prev : [task, ...prev]
              );
              const earlyUploadUrl = earlyPipeReadyRef.current.get(pipe.id);
              if (earlyUploadUrl) {
                earlyPipeReadyRef.current.delete(pipe.id);
                startPipePush(pipe.id, earlyUploadUrl);
              }
            },
            (reason) => {
              errors.push(reason instanceof Error ? reason : new Error('请求失败'));
            }
          )
        )
      );

      return { createdCount, errors };
    },
    [currentRoomRef, startPipePush]
  );

  const handleSendFilesToPeers = useCallback(
    async (targetPeers: PeerInfo[], files: File[]) => {
      if (targetPeers.length === 0 || files.length === 0) return;

      const sendRoom = room;
      if (wsRef.current && !wsRef.current.isReady()) {
        const ready = await wsRef.current.waitForReady(4000);
        if (!ready) {
          notify('正在重连局域网房间，请稍后再试', 'destructive');
          return;
        }
      }
      if (currentRoomRef.current !== sendRoom) return;

      const currentSelf = selfRef.current;
      if (!currentSelf) {
        notify('尚未连接到局域网房间，请稍后重试', 'destructive');
        return;
      }

      const latestPeers = peersRef.current;
      const resolvedTargets = targetPeers.map((orig) => {
        const exact = latestPeers.find((p) => p.id === orig.id);
        if (exact) return exact;
        const byName = latestPeers.filter(
          (p) => p.displayName === orig.displayName && p.id !== currentSelf.id
        );
        return byName.length === 1 ? byName[0] : orig;
      });

      if (transferMode === 'temp') {
        enqueueTempUploads(files, resolvedTargets);
        clearSelectedPeers();
        return;
      }

      const validFiles = files.filter((file) => {
        if (info && info.maxFileSize > 0 && file.size > info.maxFileSize) {
          notify(`无法发送“${file.name}”：超过单文件大小上限`, 'destructive');
          return false;
        }
        return true;
      });
      if (validFiles.length === 0) return;

      const directPlans: DirectPipePlan[] = [];
      let mobileLargeFallbackCount = 0;

      for (const file of validFiles) {
        const mobileLargeTargets = resolvedTargets.filter((p) => isMobileLargeFile(p, file.size));
        const directTargets = resolvedTargets.filter((p) => !isMobileLargeFile(p, file.size));

        if (mobileLargeTargets.length > 0) {
          mobileLargeFallbackCount += 1;
          enqueueTempUploads([file], mobileLargeTargets, {
            maxDownloads: mobileLargeTargets.length,
          });
        }
        for (const peer of directTargets) {
          directPlans.push({ file, peer });
        }
      }

      if (mobileLargeFallbackCount > 0 && directPlans.length === 0) {
        clearSelectedPeers();
        return;
      }

      let { createdCount, errors: failedErrors } = await dispatchDirectPipePlans(
        sendRoom,
        currentSelf,
        directPlans
      );

      if (
        createdCount === 0 &&
        failedErrors.length > 0 &&
        failedErrors.every((err) => err instanceof ApiError && err.code === 'SENDER_OFFLINE') &&
        wsRef.current
      ) {
        wsRef.current.forceReconnect();
        const reconnected = await wsRef.current.waitForReady(3500);
        if (reconnected && selfRef.current && currentRoomRef.current === sendRoom) {
          const retry = await dispatchDirectPipePlans(sendRoom, selfRef.current, directPlans);
          createdCount = retry.createdCount;
          failedErrors = retry.errors;
        }
      }

      if (createdCount > 0) {
        clearSelectedPeers();
        if (failedErrors.length > 0) {
          notify(
            `部分设备未发起成功（${failedErrors.length} 项失败：${failedErrors[0].message}）`,
            'destructive'
          );
        }
      } else if (failedErrors.length > 0) {
        notify(
          `无法发起直通传输：${failedErrors[0].message || '所选设备当前均不在线'}`,
          'destructive'
        );
      }
    },
    [
      room,
      transferMode,
      info,
      wsRef,
      selfRef,
      peersRef,
      currentRoomRef,
      enqueueTempUploads,
      clearSelectedPeers,
      dispatchDirectPipePlans,
      notify,
    ]
  );

  const handleAcceptPipe = useCallback(
    (task: ActivePipeTask) => {
      if (!task.downloadUrl) return;
      setActiveIncomingSessionIds([task.id]);
      setIncomingOffers((prev) =>
        prev.map((x) =>
          x.id === task.id
            ? { ...x, status: 'waiting_upload', bytesTransferred: 0, speedBps: 0 }
            : x
        )
      );

      const localDevice = selfRef.current?.deviceType || detectLocalDeviceType();
      const useInPageStream =
        localDevice !== 'desktop' || task.offer.fileSize <= MOBILE_PIPE_MAX_BYTES;

      if (!useInPageStream) {
        triggerNativeDownload(task.downloadUrl, task.offer.fileName);
        return;
      }

      const handle = streamPipeDownload(
        task.downloadUrl,
        task.offer.fileName,
        task.offer.mimeType,
        task.offer.fileSize,
        createIncomingProgressUpdater(task.id, setIncomingOffers)
      );

      activePipeDownloadRef.current.set(task.id, handle);
      handle.promise
        .then(({ blobUrl, bytesTransferred }) => {
          activePipeDownloadRef.current.delete(task.id);
          savedBlobUrlsRef.current.set(task.id, blobUrl);
          setIncomingOffers((prev) =>
            prev.map((x) =>
              x.id === task.id
                ? { ...x, status: 'completed', bytesTransferred, savedBlobUrl: blobUrl }
                : x
            )
          );
        })
        .catch((err: Error) => {
          activePipeDownloadRef.current.delete(task.id);
          markIncomingTaskFailed(task.id, err.message, setIncomingOffers);
        });
    },
    [selfRef]
  );

  const handleRejectPipe = useCallback(
    async (task: ActivePipeTask) => {
      setIncomingOffers((prev) => prev.filter((x) => x.id !== task.id));
      try {
        await rejectPipeOffer(task.id, selfRef.current?.id || '');
      } catch (err) {
        notify((err as Error).message, 'destructive');
      }
    },
    [selfRef, notify]
  );

  const handleCancelPipe = useCallback(
    async (task: ActivePipeTask) => {
      const upload = activePipeUploadRef.current.get(task.id);
      if (upload) {
        upload.abort();
        activePipeUploadRef.current.delete(task.id);
      }
      const download = activePipeDownloadRef.current.get(task.id);
      if (download) {
        download.abort();
        activePipeDownloadRef.current.delete(task.id);
      }
      revokeSavedBlob(task.id);
      pendingPipeFilesRef.current.delete(task.id);
      try {
        await cancelPipeSession(task.id, selfRef.current?.id || '');
      } catch {
        // ignore already closed
      }
      if (task.direction === 'incoming') {
        setIncomingOffers((prev) => prev.filter((x) => x.id !== task.id));
        setActiveIncomingSessionIds((prev) => {
          if (!prev) return null;
          const rest = prev.filter((id) => id !== task.id);
          return rest.length > 0 ? rest : null;
        });
      } else {
        setOutgoingPipes((prev) => prev.filter((x) => x.id !== task.id));
      }
    },
    [selfRef, revokeSavedBlob]
  );

  const handleAcceptBatch = useCallback(
    async (
      selectedTasks: ActivePipeTask[],
      rejectedTasks: ActivePipeTask[],
      mode: 'zip' | 'sequential'
    ) => {
      if (selectedTasks.length === 0) return;

      batchCancelledRef.current = false;
      clearBatchZip();
      setBatchMode(mode);
      setActiveIncomingSessionIds(selectedTasks.map((t) => t.id));

      const selfId = selfRef.current?.id || '';
      const rejectedIdSet = new Set(rejectedTasks.map((t) => t.id));
      const selectedIdSet = new Set(selectedTasks.map((t) => t.id));

      if (rejectedTasks.length > 0) {
        setIncomingOffers((prev) => prev.filter((x) => !rejectedIdSet.has(x.id)));
        void Promise.allSettled(rejectedTasks.map((t) => rejectPipeOffer(t.id, selfId)));
      }

      setIncomingOffers((prev) =>
        prev.map((x) =>
          selectedIdSet.has(x.id)
            ? { ...x, status: 'waiting_upload', bytesTransferred: 0, speedBps: 0 }
            : x
        )
      );

      if (mode === 'zip') {
        await executeBatchZipDownload({
          selectedTasks,
          batchCancelledRef,
          activePipeDownloadRef,
          batchZipUrlRef,
          setIncomingOffers,
          setBatchZip,
          setBatchZipError,
          notify,
        });
      } else {
        await executeBatchSequentialDownload({
          selectedTasks,
          localDevice: selfRef.current?.deviceType || detectLocalDeviceType(),
          batchCancelledRef,
          activePipeDownloadRef,
          savedBlobUrlsRef,
          setIncomingOffers,
        });
      }
    },
    [selfRef, clearBatchZip, notify]
  );

  const handleRejectBatch = useCallback(
    async (tasks: ActivePipeTask[]) => {
      const idSet = new Set(tasks.map((t) => t.id));
      const selfId = selfRef.current?.id || '';
      tasks.forEach((t) => revokeSavedBlob(t.id));
      setIncomingOffers((prev) => prev.filter((x) => !idSet.has(x.id)));
      setActiveIncomingSessionIds(null);
      setBatchMode(null);
      clearBatchZip();
      await Promise.allSettled(
        tasks
          .filter((t) => t.status === 'waiting_accept')
          .map((t) => rejectPipeOffer(t.id, selfId))
      );
    },
    [selfRef, clearBatchZip, revokeSavedBlob]
  );

  const handleCancelBatch = useCallback(
    async (tasks: ActivePipeTask[]) => {
      batchCancelledRef.current = true;
      const idSet = new Set(tasks.map((t) => t.id));
      const selfId = selfRef.current?.id || '';

      for (const t of tasks) {
        const dl = activePipeDownloadRef.current.get(t.id);
        if (dl) {
          dl.abort();
          activePipeDownloadRef.current.delete(t.id);
        }
        revokeSavedBlob(t.id);
      }
      clearBatchZip();
      setActiveIncomingSessionIds(null);
      setBatchMode(null);
      setIncomingOffers((prev) => prev.filter((x) => !idSet.has(x.id)));

      await Promise.allSettled(
        tasks
          .filter((t) => t.status !== 'completed' && t.status !== 'rejected')
          .map((t) => cancelPipeSession(t.id, selfId))
      );
    },
    [selfRef, clearBatchZip, revokeSavedBlob]
  );

  const handleDismissIncoming = useCallback(
    (pipeId: string) => {
      revokeSavedBlob(pipeId);
      setActiveIncomingSessionIds((prev) => {
        if (!prev) return null;
        const rest = prev.filter((id) => id !== pipeId);
        return rest.length > 0 ? rest : null;
      });
      setIncomingOffers((prev) => prev.filter((x) => x.id !== pipeId));
    },
    [revokeSavedBlob]
  );

  const handleDismissBatch = useCallback(
    (taskIds: string[]) => {
      const idSet = new Set(taskIds);
      taskIds.forEach((id) => revokeSavedBlob(id));
      clearBatchZip();
      setActiveIncomingSessionIds(null);
      setBatchMode(null);
      setIncomingOffers((prev) => prev.filter((x) => !idSet.has(x.id)));
    },
    [clearBatchZip, revokeSavedBlob]
  );

  const handleDismissOutgoing = useCallback((pipeId: string) => {
    const timer = outgoingDismissTimersRef.current.get(pipeId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      outgoingDismissTimersRef.current.delete(pipeId);
    }
    setOutgoingPipes((prev) => prev.filter((x) => x.id !== pipeId));
  }, []);

  const handleClearFinishedOutgoing = useCallback(() => {
    setOutgoingPipes((prev) =>
      prev.filter((task) => {
        const isTerminal =
          task.status === 'completed' ||
          task.status === 'rejected' ||
          task.status === 'cancelled' ||
          task.status === 'failed';
        if (isTerminal) {
          const timer = outgoingDismissTimersRef.current.get(task.id);
          if (timer !== undefined) {
            window.clearTimeout(timer);
            outgoingDismissTimersRef.current.delete(task.id);
          }
        }
        return !isTerminal;
      })
    );
  }, []);

  return {
    incomingOffers,
    activeIncomingSessionIds,
    outgoingPipes,
    batchMode,
    batchZip,
    batchZipError,
    handlePipeEvent,
    pruneWaitingPipesOnReconnect,
    syncPeerNameInPipes,
    resetAllPipes,
    handleSendFilesToPeers,
    handleAcceptPipe,
    handleRejectPipe,
    handleCancelPipe,
    handleDismissIncoming,
    handleAcceptBatch,
    handleRejectBatch,
    handleCancelBatch,
    handleDismissBatch,
    handleDismissOutgoing,
    handleClearFinishedOutgoing,
    setDockHovered,
  };
}
