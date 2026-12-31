import type { PipeOffer } from './api';

export interface ActivePipeTask {
  id: string;
  direction: 'outgoing' | 'incoming';
  offer: PipeOffer;
  downloadUrl?: string;
  savedBlobUrl?: string;
  status:
    | 'waiting_accept'
    | 'waiting_upload'
    | 'streaming'
    | 'completed'
    | 'rejected'
    | 'cancelled'
    | 'failed';
  bytesTransferred: number;
  totalBytes: number;
  speedBps: number;
  reason?: string;
}

export interface BatchZipResult {
  url: string;
  fileName: string;
  count: number;
  totalBytes: number;
}

export interface TempUploadTask {
  id: string;
  fileName: string;
  targetName?: string;
  loaded: number;
  total: number;
  speedBps: number;
  abort: () => void;
}
