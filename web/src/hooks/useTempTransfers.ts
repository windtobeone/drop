import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { PeerInfo, ServerConfigInfo, TempItem } from '../types/api';
import type { TempUploadTask } from '../types/transfer';
import { createTextSnippet, deleteTempItem, lookupByCode, uploadTempFile } from '../lib/api';
import { loadDeleteTokens, saveDeleteTokens, type StoredDeleteToken } from '../lib/storage';
import type { ToastVariant } from '../components/ToastStack';

const LS_DELETE_TOKENS_KEY = 'drop.deleteTokens';

export interface TempUploadOverrides {
  maxDownloads?: number;
  visibility?: 'public' | 'code';
  customCode?: string;
}

interface UseTempTransfersParams {
  room: string;
  self: PeerInfo | null;
  selfRef: MutableRefObject<PeerInfo | null>;
  currentRoomRef: MutableRefObject<string>;
  info: ServerConfigInfo | null;
  ttlSeconds: number;
  maxDownloads: number;
  composerVisibility: 'public' | 'code';
  setItems: Dispatch<SetStateAction<TempItem[]>>;
  clearSelectedPeers: () => void;
  notify: (message: string, variant?: ToastVariant) => void;
}

function summarizePeerTargets(targets: PeerInfo[]): string {
  if (targets.length === 0) return '';
  if (targets.length === 1) return targets[0].displayName;
  return `${targets[0].displayName} 等 ${targets.length} 台设备`;
}

export function useTempTransfers({
  room,
  self,
  selfRef,
  currentRoomRef,
  info,
  ttlSeconds,
  maxDownloads,
  composerVisibility,
  setItems,
  clearSelectedPeers,
  notify,
}: UseTempTransfersParams) {
  const [ownedDeleteTokens, setOwnedDeleteTokens] = useState<Record<string, StoredDeleteToken>>(
    () => loadDeleteTokens(LS_DELETE_TOKENS_KEY)
  );
  const [uploadTasks, setUploadTasks] = useState<TempUploadTask[]>([]);
  const [pickupItem, setPickupItem] = useState<TempItem | null>(null);
  const [createdPrivateItem, setCreatedPrivateItem] = useState<TempItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TempItem | null>(null);
  const [deletingItem, setDeletingItem] = useState(false);

  const activeTempUploadsRef = useRef<Map<string, () => void>>(new Map());

  useEffect(() => {
    const tempUploads = activeTempUploadsRef.current;
    return () => {
      tempUploads.forEach((abort) => abort());
      tempUploads.clear();
    };
  }, []);

  const rememberDeleteToken = useCallback(
    (itemId: string, token?: string, expiresAtISO?: string) => {
      if (!token) return;
      const parsedExp = expiresAtISO ? Date.parse(expiresAtISO) : NaN;
      const expiresAt = Number.isFinite(parsedExp) ? parsedExp : Date.now() + 24 * 60 * 60 * 1000;
      setOwnedDeleteTokens((prev) => {
        const next = { ...prev, [itemId]: { token, expiresAt } };
        saveDeleteTokens(LS_DELETE_TOKENS_KEY, next);
        return next;
      });
    },
    []
  );

  const forgetDeleteToken = useCallback((itemId: string) => {
    setOwnedDeleteTokens((prev) => {
      if (!(itemId in prev)) return prev;
      const next = { ...prev };
      delete next[itemId];
      saveDeleteTokens(LS_DELETE_TOKENS_KEY, next);
      return next;
    });
  }, []);

  // Uploads 1 single file copy on the server even when targeting multiple selected peers.
  const enqueueTempUploads = useCallback(
    (files: File[], targetPeers: PeerInfo[] = [], overrides?: TempUploadOverrides) => {
      const currentSelf = selfRef.current;
      const targetIds = targetPeers.map((p) => p.id);
      const targetLabel = summarizePeerTargets(targetPeers);
      const effectiveMaxDownloads =
        overrides?.maxDownloads !== undefined ? overrides.maxDownloads : maxDownloads;
      const effectiveVisibility = targetIds.length > 0 ? undefined : overrides?.visibility;
      const showReceipt = effectiveVisibility === 'code' && files.length === 1;

      files.forEach((file, idx) => {
        if (info && info.maxFileSize > 0 && file.size > info.maxFileSize) {
          notify(`无法上传“${file.name}”：超过单文件大小上限`, 'destructive');
          return;
        }
        const taskId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const startedAt = performance.now();
        const uploadRoom = room;

        const handle = uploadTempFile({
          file,
          room: uploadRoom,
          senderId: currentSelf?.id || '',
          senderName: currentSelf?.displayName || '',
          visibility: effectiveVisibility,
          customCode: idx === 0 && files.length === 1 ? overrides?.customCode : undefined,
          targetPeerIds: targetIds.length > 0 ? targetIds : undefined,
          ttlSeconds,
          maxDownloads: effectiveMaxDownloads,
          onProgress: (loaded, total) => {
            const elapsedSec = Math.max(0.1, (performance.now() - startedAt) / 1000);
            const speedBps = loaded / elapsedSec;
            setUploadTasks((prev) =>
              prev.map((t) =>
                t.id === taskId ? { ...t, loaded, total: total || file.size, speedBps } : t
              )
            );
          },
        });
        activeTempUploadsRef.current.set(taskId, handle.abort);

        setUploadTasks((prev) => [
          ...prev,
          {
            id: taskId,
            fileName: file.name,
            targetName:
              targetLabel || (effectiveVisibility === 'code' ? '私密取件柜' : undefined),
            loaded: 0,
            total: file.size,
            speedBps: 0,
            abort: handle.abort,
          },
        ]);

        handle.promise
          .then((item) => {
            activeTempUploadsRef.current.delete(taskId);
            setUploadTasks((prev) => prev.filter((t) => t.id !== taskId));
            rememberDeleteToken(item.id, item.deleteToken, item.expiresAt);
            if (currentRoomRef.current !== uploadRoom) return;
            const cleanItem: TempItem = { ...item, deleteToken: undefined };
            setItems((prev) =>
              prev.some((x) => x.id === cleanItem.id) ? prev : [cleanItem, ...prev]
            );
            if (showReceipt) {
              setCreatedPrivateItem(cleanItem);
            }
          })
          .catch((err: Error) => {
            activeTempUploadsRef.current.delete(taskId);
            setUploadTasks((prev) => prev.filter((t) => t.id !== taskId));
            if (currentRoomRef.current === uploadRoom) {
              notify(err.message, 'destructive');
            }
          });
      });
    },
    [info, room, ttlSeconds, maxDownloads, selfRef, currentRoomRef, setItems, notify, rememberDeleteToken]
  );

  const handleSendText = useCallback(
    async (
      content: string,
      targetPeers: PeerInfo[] = [],
      opts?: { visibility?: 'public' | 'code'; customCode?: string }
    ) => {
      const currentSelf = selfRef.current;
      const targetIds = targetPeers.map((p) => p.id);
      const effectiveVisibility = targetIds.length > 0 ? undefined : opts?.visibility;
      const sendRoom = room;
      try {
        const item = await createTextSnippet({
          room: sendRoom,
          senderId: currentSelf?.id || '',
          senderName: currentSelf?.displayName || '',
          visibility: effectiveVisibility,
          code: targetIds.length === 0 ? opts?.customCode : undefined,
          targetPeerIds: targetIds.length > 0 ? targetIds : undefined,
          content,
          ttlSeconds,
        });
        rememberDeleteToken(item.id, item.deleteToken, item.expiresAt);
        if (currentRoomRef.current !== sendRoom) return;
        const cleanItem: TempItem = { ...item, deleteToken: undefined };
        setItems((prev) =>
          prev.some((x) => x.id === cleanItem.id) ? prev : [cleanItem, ...prev]
        );
        if (targetIds.length > 0) {
          clearSelectedPeers();
        }
        if (effectiveVisibility === 'code') {
          setCreatedPrivateItem(cleanItem);
        }
      } catch (err) {
        notify((err as Error).message, 'destructive');
        throw err;
      }
    },
    [room, ttlSeconds, selfRef, currentRoomRef, setItems, clearSelectedPeers, notify, rememberDeleteToken]
  );

  // Global Ctrl+V clipboard paste (ignored when any dialog or editable control is active).
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (document.querySelector('[aria-modal="true"]')) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const cd = e.clipboardData;
      if (!cd) return;

      const pastedFiles = Array.from(cd.files || []);
      if (pastedFiles.length > 0) {
        e.preventDefault();
        enqueueTempUploads(pastedFiles, [], { visibility: composerVisibility });
        return;
      }

      const text = cd.getData('text/plain');
      if (text && text.trim()) {
        e.preventDefault();
        void handleSendText(text, [], { visibility: composerVisibility }).catch(() => {});
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [enqueueTempUploads, handleSendText, composerVisibility]);

  const canDeleteItem = useCallback(
    (item: TempItem) =>
      Boolean(ownedDeleteTokens[item.id]?.token || (self?.id && item.senderId === self.id)),
    [ownedDeleteTokens, self?.id]
  );

  const handleConfirmDelete = useCallback(
    async (item: TempItem) => {
      setDeletingItem(true);
      try {
        await deleteTempItem(
          item.id,
          room,
          ownedDeleteTokens[item.id]?.token,
          selfRef.current?.id
        );
        setItems((prev) => prev.filter((x) => x.id !== item.id));
        forgetDeleteToken(item.id);
        setDeleteTarget(null);
      } catch (err) {
        notify((err as Error).message, 'destructive');
      } finally {
        setDeletingItem(false);
      }
    },
    [room, ownedDeleteTokens, selfRef, setItems, forgetDeleteToken, notify]
  );

  const handleLookupCode = useCallback(
    async (code: string) => {
      try {
        const found = await lookupByCode(code);
        setPickupItem(found);
      } catch (err) {
        notify((err as Error).message, 'destructive');
      }
    },
    [notify]
  );

  const syncPeerNameInPopups = useCallback((peer: PeerInfo) => {
    setPickupItem((prev) =>
      prev && prev.senderId === peer.id && prev.senderName !== peer.displayName
        ? { ...prev, senderName: peer.displayName }
        : prev
    );
    setCreatedPrivateItem((prev) =>
      prev && prev.senderId === peer.id && prev.senderName !== peer.displayName
        ? { ...prev, senderName: peer.displayName }
        : prev
    );
  }, []);

  const resetTempTransfers = useCallback(() => {
    activeTempUploadsRef.current.forEach((abort) => abort());
    activeTempUploadsRef.current.clear();
    setUploadTasks([]);
    setPickupItem(null);
    setCreatedPrivateItem(null);
    setDeleteTarget(null);
  }, []);

  return {
    uploadTasks,
    pickupItem,
    createdPrivateItem,
    deleteTarget,
    deletingItem,
    setPickupItem,
    setCreatedPrivateItem,
    setDeleteTarget,
    enqueueTempUploads,
    handleSendText,
    canDeleteItem,
    handleConfirmDelete,
    handleLookupCode,
    forgetDeleteToken,
    syncPeerNameInPopups,
    resetTempTransfers,
  };
}
