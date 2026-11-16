/** OS-backed encryption only; the calling plugin owns persistence and identifiers. */
export const SECURE_STORAGE_CONTRACT = {
  contract: "yomni.platform.secure-storage",
  apiVersion: 1,
} as const;
export interface SecureStorageStatus {
  readonly available: boolean;
}
export interface SecureStorageCiphertext {
  readonly ciphertext: string;
}
export interface SecureStoragePlaintext {
  readonly value: string;
}
