import type { ApiErrorBody, PipeOffer, ServerConfigInfo, TempItem } from '../types/api';

let activePeerToken = '';

export function setActivePeerToken(token: string): void {
  activePeerToken = token;
}

function peerAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  if (activePeerToken) {
    return { ...extra, 'X-Peer-Token': activePeerToken };
  }
  return extra;
}

export class ApiError extends Error {
  code?: string;
  status: number;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function parseError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as ApiErrorBody;
    if (body.error?.message) {
      return new ApiError(body.error.message, res.status, body.error.code);
    }
  } catch {
    // ignore json parse failure
  }
  return new ApiError(`请求失败 (HTTP ${res.status})`, res.status);
}

export async function fetchServerInfo(): Promise<ServerConfigInfo> {
  const res = await fetch('/api/info', { cache: 'no-store' });
  if (!res.ok) {
    throw await parseError(res);
  }
  return (await res.json()) as ServerConfigInfo;
}

export interface UploadTaskHandle {
  promise: Promise<TempItem>;
  abort: () => void;
}

export interface UploadFileOptions {
  file: File;
  room: string;
  senderId: string;
  senderName: string;
  visibility?: 'public' | 'code';
  customCode?: string;
  targetPeerId?: string;
  targetPeerIds?: string[];
  ttlSeconds?: number;
  maxDownloads?: number;
  onProgress?: (loaded: number, total: number) => void;
}

/**
 * Streams a file via multipart XHR with real-time progress and cancellation.
 * Metadata is placed in query params so the Go backend streams directly to disk with zero double-buffering.
 */
export function uploadTempFile(opts: UploadFileOptions): UploadTaskHandle {
  const xhr = new XMLHttpRequest();
  const params = new URLSearchParams();
  params.set('room', opts.room);
  if (opts.senderId) params.set('senderId', opts.senderId);
  if (opts.senderName) params.set('senderName', opts.senderName);
  if (opts.visibility) params.set('visibility', opts.visibility);
  if (opts.customCode) params.set('code', opts.customCode);
  if (opts.targetPeerIds && opts.targetPeerIds.length > 0) {
    params.set('targetPeerIds', opts.targetPeerIds.join(','));
  } else if (opts.targetPeerId) {
    params.set('targetPeerId', opts.targetPeerId);
  }
  if (opts.ttlSeconds && opts.ttlSeconds > 0) params.set('ttlSeconds', String(opts.ttlSeconds));
  if (opts.maxDownloads && opts.maxDownloads > 0) params.set('maxDownloads', String(opts.maxDownloads));

  const promise = new Promise<TempItem>((resolve, reject) => {
    xhr.open('POST', `/api/files?${params.toString()}`);
    if (activePeerToken) {
      xhr.setRequestHeader('X-Peer-Token', activePeerToken);
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && opts.onProgress) {
        opts.onProgress(ev.loaded, ev.total);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as TempItem);
        } catch {
          reject(new Error('解析上传响应失败'));
        }
        return;
      }
      try {
        const body = JSON.parse(xhr.responseText) as ApiErrorBody;
        reject(new Error(body.error?.message || `上传失败 (${xhr.status})`));
      } catch {
        reject(new Error(`上传失败 (HTTP ${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error('网络连接中断，上传失败'));
    xhr.onabort = () => reject(new Error('上传已取消'));

    const form = new FormData();
    form.append('file', opts.file, opts.file.name);
    xhr.send(form);
  });

  return {
    promise,
    abort: () => xhr.abort(),
  };
}

export async function deleteTempItem(
  id: string,
  room: string,
  deleteToken?: string,
  peerId?: string
): Promise<void> {
  const params = new URLSearchParams();
  params.set('room', room);
  if (peerId) params.set('peerId', peerId);
  const headers = peerAuthHeaders(deleteToken ? { 'X-Delete-Token': deleteToken } : {});
  const res = await fetch(`/api/files/${encodeURIComponent(id)}?${params.toString()}`, {
    method: 'DELETE',
    headers,
  });
  if (!res.ok) {
    throw await parseError(res);
  }
}

export async function createTextSnippet(input: {
  room: string;
  senderId: string;
  senderName: string;
  visibility?: 'public' | 'code';
  code?: string;
  targetPeerId?: string;
  targetPeerIds?: string[];
  content: string;
  ttlSeconds?: number;
}): Promise<TempItem> {
  const res = await fetch('/api/texts', {
    method: 'POST',
    headers: peerAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw await parseError(res);
  }
  return (await res.json()) as TempItem;
}

export async function lookupByCode(code: string): Promise<TempItem> {
  const res = await fetch(`/api/codes/${encodeURIComponent(code.trim().toUpperCase())}`, {
    cache: 'no-store',
  });
  if (!res.ok) {
    throw await parseError(res);
  }
  return (await res.json()) as TempItem;
}

export async function createPipeOffer(input: {
  room: string;
  senderId: string;
  senderName: string;
  targetPeerId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
}): Promise<{ pipe: PipeOffer; uploadToken: string }> {
  const res = await fetch('/api/pipes', {
    method: 'POST',
    headers: peerAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw await parseError(res);
  }
  return (await res.json()) as { pipe: PipeOffer; uploadToken: string };
}

export async function rejectPipeOffer(id: string, peerId: string): Promise<void> {
  const res = await fetch(`/api/pipes/${encodeURIComponent(id)}/reject`, {
    method: 'POST',
    headers: peerAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ peerId }),
  });
  if (!res.ok) {
    throw await parseError(res);
  }
}

export async function cancelPipeSession(id: string, peerId: string): Promise<void> {
  const res = await fetch(`/api/pipes/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    headers: peerAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ peerId }),
  });
  if (!res.ok && res.status !== 404) {
    throw await parseError(res);
  }
}

export interface PipeUploadHandle {
  promise: Promise<{ status: string; bytesTransferred: number }>;
  abort: () => void;
}

/**
 * Streams a File directly via PUT into the Go zero-disk io.Pipe channel.
 */
export function streamPipeUpload(
  uploadUrl: string,
  file: File,
  onProgress?: (loaded: number, total: number) => void
): PipeUploadHandle {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<{ status: string; bytesTransferred: number }>((resolve, reject) => {
    xhr.open('PUT', uploadUrl);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');

    xhr.upload.onprogress = (ev) => {
      if (onProgress) {
        onProgress(ev.loaded, ev.lengthComputable ? ev.total : file.size);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as { status: string; bytesTransferred: number });
        } catch {
          resolve({ status: 'completed', bytesTransferred: file.size });
        }
        return;
      }
      try {
        const body = JSON.parse(xhr.responseText) as ApiErrorBody;
        reject(new Error(body.error?.message || `直通传输失败 (${xhr.status})`));
      } catch {
        reject(new Error(`直通传输失败 (HTTP ${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error('直通传输连接中断'));
    xhr.onabort = () => reject(new Error('直通传输已取消'));
    xhr.send(file);
  });

  return {
    promise,
    abort: () => xhr.abort(),
  };
}

/**
 * Maximum file size (200 MiB) buffered in browser memory for Scheme A in-page
 * fetch() zero-disk streaming. Larger files targeting mobile/tablet devices
 * automatically fall back to targeted burn-after-download temp storage.
 */
export const MOBILE_PIPE_MAX_BYTES = 200 * 1024 * 1024;

export interface PipeChunksResult {
  chunks: ArrayBuffer[];
  bytesTransferred: number;
}

export interface PipeChunksHandle {
  promise: Promise<PipeChunksResult>;
  abort: () => void;
}

export interface PipeDownloadResult {
  blobUrl: string;
  bytesTransferred: number;
}

export interface PipeDownloadHandle {
  promise: Promise<PipeDownloadResult>;
  abort: () => void;
}

export function triggerBlobSave(blobUrl: string, fileName: string): void {
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = fileName || 'download';
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    a.remove();
  }, 1000);
}

/**
 * Streams a pipe download into raw ArrayBuffer chunks via fetch + ReadableStream.
 * Used both by single-file saves and Scheme A multi-file ZIP batch packaging.
 */
export function streamPipeChunks(
  downloadUrl: string,
  expectedSize: number,
  onProgress?: (loaded: number, total: number) => void
): PipeChunksHandle {
  const controller = new AbortController();

  const promise = (async (): Promise<PipeChunksResult> => {
    let res: Response;
    try {
      res = await fetch(downloadUrl, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal,
      });
    } catch {
      if (controller.signal.aborted) {
        throw new Error('直通传输已取消');
      }
      throw new Error('直通下载连接中断，请检查局域网连接');
    }

    if (!res.ok) {
      throw await parseError(res);
    }

    const headerLen = Number(res.headers.get('Content-Length') || 0);
    const total = expectedSize > 0 ? expectedSize : headerLen > 0 ? headerLen : 0;
    const chunks: ArrayBuffer[] = [];
    let received = 0;

    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      let lastEmit = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            const ab: ArrayBuffer =
              value.byteOffset === 0 &&
              value.byteLength === value.buffer.byteLength &&
              value.buffer instanceof ArrayBuffer
                ? value.buffer
                : value.slice().buffer;
            chunks.push(ab);
            received += value.byteLength;
            const now = performance.now();
            if (onProgress && now - lastEmit >= 120) {
              lastEmit = now;
              onProgress(received, total);
            }
          }
        }
      } catch {
        if (controller.signal.aborted) {
          throw new Error('直通传输已取消');
        }
        throw new Error('接收文件流中断');
      }
    } else {
      const buf = await res.arrayBuffer();
      chunks.push(buf);
      received = buf.byteLength;
    }

    if (expectedSize > 0 && received !== expectedSize) {
      throw new Error('接收字节数不完整，传输已中断');
    }

    if (onProgress) {
      onProgress(received, total || received);
    }

    return { chunks, bytesTransferred: received };
  })();

  return {
    promise,
    abort: () => controller.abort(),
  };
}

/**
 * Scheme A receiver-side in-page streaming download via fetch + ReadableStream.
 * Eliminates mobile browsers' hidden-iframe handoff to external DownloadManagers
 * that issue a second GET/HEAD and break one-shot zero-disk io.Pipe streams.
 */
export function streamPipeDownload(
  downloadUrl: string,
  fileName: string,
  _mimeType: string,
  expectedSize: number,
  onProgress?: (loaded: number, total: number) => void
): PipeDownloadHandle {
  const chunkHandle = streamPipeChunks(downloadUrl, expectedSize, onProgress);

  const promise = chunkHandle.promise.then(({ chunks, bytesTransferred }) => {
    // Always force application/octet-stream to prevent same-origin HTML/SVG execution via blob: URLs.
    const blob = new Blob(chunks, {
      type: 'application/octet-stream',
    });
    const blobUrl = URL.createObjectURL(blob);
    triggerBlobSave(blobUrl, fileName);
    return { blobUrl, bytesTransferred };
  });

  return {
    promise,
    abort: chunkHandle.abort,
  };
}

/**
 * Triggers a native browser download without buffering the file in JS memory
 * (used for > 200 MiB desktop streams; server sends Content-Disposition: attachment).
 */
export function triggerNativeDownload(url: string, fileName?: string): void {
  const a = document.createElement('a');
  a.href = url;
  if (fileName) a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    a.remove();
  }, 1000);
}

