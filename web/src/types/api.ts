export type DeviceType = 'desktop' | 'mobile' | 'tablet';
export type TransferMode = 'pipe' | 'temp';
export type TempVisibility = 'public' | 'code' | 'targeted';

export interface ServerConfigInfo {
  version: string;
  defaultRoom: string;
  maxFileSize: number;
  maxStorage: number;
  usedStorage: number;
  defaultTtlSeconds: number;
  maxTtlSeconds: number;
  pipeTimeoutSeconds: number;
  lanUrls: string[];
  publicUrl: string;
}

export interface PeerInfo {
  id: string;
  displayName: string;
  deviceType: DeviceType;
  deviceLabel: string;
  room: string;
  joinedAt: string;
}

export interface TempItem {
  id: string;
  code: string;
  room: string;
  visibility?: TempVisibility;
  kind: 'file' | 'text';
  name: string;
  mimeType: string;
  size: number;
  textContent: string;
  senderId: string;
  senderName: string;
  targetPeerId: string;
  targetPeerIds?: string[];
  targetPeerNames?: string[];
  createdAt: string;
  expiresAt: string;
  maxDownloads: number;
  downloadCount: number;
  downloadUrl: string;
  deleteToken?: string;
}

export interface PipeOffer {
  id: string;
  room: string;
  senderId: string;
  senderName: string;
  targetPeerId: string;
  targetPeerName: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  status: string;
  createdAt: string;
  expiresAt: string;
}

export interface StorageUsage {
  used: number;
  max: number;
}

export interface WelcomePayload {
  self: PeerInfo;
  peerToken?: string;
  peers: PeerInfo[];
  items: TempItem[];
  storage: StorageUsage;
}

export interface PipeOfferEvent {
  pipe: PipeOffer;
  downloadToken: string;
  downloadUrl: string;
}

export interface PipeReadyEvent {
  id: string;
  uploadUrl: string;
}

export interface PipeProgressEvent {
  id: string;
  bytesTransferred: number;
  totalBytes: number;
}

export interface PipeCompletedEvent {
  id: string;
  bytesTransferred: number;
}

export interface PipeRejectedEvent {
  id: string;
  reason: string;
}

export interface PipeClosedEvent {
  id: string;
  status: 'cancelled' | 'failed';
  reason: string;
}

export interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
  };
}

