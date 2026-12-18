import { readFileSync } from 'node:fs';

/**
 * Compute SHA-256 hex digest of an in-memory string or byte buffer.
 *
 * @param data  Content string or raw bytes.
 * @returns     64-character lowercase hex string.
 */
export function hashBytes(data: Uint8Array | string): string {
    const hasher = new Bun.CryptoHasher('sha256');
    hasher.update(data);
    return hasher.digest('hex');
}

/**
 * Compute SHA-256 hex digest of a file.
 *
 * @param filePath  Absolute or relative path to the file.
 * @returns         64-character lowercase hex string.
 * @throws          ENOENT when the file does not exist.
 */
export function hashContent(filePath: string): string {
    return hashBytes(readFileSync(filePath));
}
