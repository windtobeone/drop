import type { ApiErrorBody, PipeOffer, ServerConfigInfo, TempItem } from '../types/api';

async function parseError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as ApiErrorBody;
    if (body.error?.message) {
      return body.error.message;
    }
  } catch {
    // ignore json parse failure
  }
  return `请求失败 (HTTP ${res.status})`;
}

export async function fetchServerInfo(): Promise<ServerConfigInfo> {
  const res = await fetch('/api/info', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(await parseError(res));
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
  if (opts.targetPeerIds && opts.targetPeerIds.length > 0) {
    params.set('targetPeerIds', opts.targetPeerIds.join(','));
  } else if (opts.targetPeerId) {
    params.set('targetPeerId', opts.targetPeerId);
  }
  if (opts.ttlSeconds && opts.ttlSeconds > 0) params.set('ttlSeconds', String(opts.ttlSeconds));
  if (opts.maxDownloads && opts.maxDownloads > 0) params.set('maxDownloads', String(opts.maxDownloads));

  const promise = new Promise<TempItem>((resolve, reject) => {
    xhr.open('POST', `/api/files?${params.toString()}`);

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

export async function deleteTempItem(id: string, room: string): Promise<void> {
  const res = await fetch(`/api/files/${encodeURIComponent(id)}?room=${encodeURIComponent(room)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    throw new Error(await parseError(res));
  }
}

export async function createTextSnippet(input: {
  room: string;
  senderId: string;
  senderName: string;
  targetPeerId?: string;
  targetPeerIds?: string[];
  content: string;
  ttlSeconds?: number;
}): Promise<TempItem> {
  const res = await fetch('/api/texts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  return (await res.json()) as TempItem;
}

export async function lookupByCode(code: string): Promise<TempItem> {
  const res = await fetch(`/api/codes/${encodeURIComponent(code.trim().toUpperCase())}`, {
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(await parseError(res));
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
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  return (await res.json()) as { pipe: PipeOffer; uploadToken: string };
}

export async function rejectPipeOffer(id: string, peerId: string): Promise<void> {
  const res = await fetch(`/api/pipes/${encodeURIComponent(id)}/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ peerId }),
  });
  if (!res.ok) {
    throw new Error(await parseError(res));
  }
}

export async function cancelPipeSession(id: string, peerId: string): Promise<void> {
  const res = await fetch(`/api/pipes/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ peerId }),
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(await parseError(res));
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
 * Triggers a native browser download without buffering the file in JS memory.
 */
export function triggerNativeDownload(url: string): void {
  const iframe = document.createElement('iframe');
  iframe.style.display = 'none';
  iframe.src = url;
  document.body.appendChild(iframe);
  window.setTimeout(() => {
    iframe.remove();
  }, 60_000);
}

