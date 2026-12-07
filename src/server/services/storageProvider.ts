import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { StorageProviderKind } from '../../shared/types/tenant.ts';
import { getServerEnv } from '../config/env.ts';
import {
  AppError,
  InternalServerError,
  NotFoundError,
} from '../errors/AppError.ts';

export interface StoredObjectResult {
  sizeBytes: number;
  sha256: string;
  headerBytes: Buffer;
}

export interface StorageProvider {
  readonly kind: StorageProviderKind;
  readonly bucketName: string | null;
  putObjectFromBuffer(
    objectKey: string,
    data: Buffer,
    contentType: string,
  ): Promise<StoredObjectResult>;
  putObjectFromStream(
    objectKey: string,
    stream: Readable,
    contentType: string,
  ): Promise<StoredObjectResult>;
  writeChunk(
    tempSessionKey: string,
    chunkIndex: number,
    data: Buffer,
  ): Promise<void>;
  assembleChunks(
    tempSessionKey: string,
    totalChunks: number,
    targetObjectKey: string,
  ): Promise<StoredObjectResult>;
  cleanupTempChunks(tempSessionKey: string): Promise<void>;
  openReadStream(objectKey: string): Promise<Readable>;
  readHeadBytes(objectKey: string, maxBytes: number): Promise<Buffer>;
  computeSha256(objectKey: string): Promise<string>;
  deleteObject(objectKey: string): Promise<void>;
  objectExists(objectKey: string): Promise<boolean>;
}

function normalizeObjectKey(key: string): string {
  const cleaned = key.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || cleaned.includes('\0')) {
    throw new InternalServerError('Invalid internal storage object key.');
  }
  return cleaned;
}

export class LocalDiskStorageProvider implements StorageProvider {
  public readonly kind: StorageProviderKind = 'local';
  public readonly bucketName: string | null = null;
  private readonly rootDir: string;

  constructor(rootDir?: string) {
    const resolvedRoot = path.resolve(
      rootDir ?? getServerEnv().storageLocalDir,
    );
    this.rootDir = resolvedRoot;
  }

  private resolveSafePath(objectKey: string): string {
    const normalized = normalizeObjectKey(objectKey);
    const resolved = path.resolve(this.rootDir, normalized);
    if (resolved !== this.rootDir && !resolved.startsWith(this.rootDir + path.sep)) {
      throw new InternalServerError('Storage path confinement check failed.');
    }
    return resolved;
  }

  public async putObjectFromBuffer(
    objectKey: string,
    data: Buffer,
    _contentType: string,
  ): Promise<StoredObjectResult> {
    const targetPath = this.resolveSafePath(objectKey);
    await fsp.mkdir(path.dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
    await fsp.writeFile(tmpPath, data);
    await fsp.rename(tmpPath, targetPath);

    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    return {
      sizeBytes: data.length,
      sha256,
      headerBytes: data.subarray(0, 512),
    };
  }

  public async putObjectFromStream(
    objectKey: string,
    stream: Readable,
    _contentType: string,
  ): Promise<StoredObjectResult> {
    const targetPath = this.resolveSafePath(objectKey);
    await fsp.mkdir(path.dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.tmp-${crypto.randomBytes(6).toString('hex')}`;

    const hash = crypto.createHash('sha256');
    let sizeBytes = 0;
    const headerChunks: Buffer[] = [];
    let headerCaptured = 0;

    const writeStream = fs.createWriteStream(tmpPath);

    try {
      await new Promise<void>((resolve, reject) => {
        stream.on('data', (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          sizeBytes += buf.length;
          hash.update(buf);
          if (headerCaptured < 512) {
            const needed = 512 - headerCaptured;
            const slice = buf.subarray(0, needed);
            headerChunks.push(slice);
            headerCaptured += slice.length;
          }
          if (!writeStream.write(buf)) {
            stream.pause();
          }
        });
        writeStream.on('drain', () => {
          stream.resume();
        });
        stream.on('error', reject);
        writeStream.on('error', reject);
        stream.on('end', () => {
          writeStream.end();
        });
        writeStream.on('finish', resolve);
      });

      await fsp.rename(tmpPath, targetPath);
      return {
        sizeBytes,
        sha256: hash.digest('hex'),
        headerBytes: Buffer.concat(headerChunks),
      };
    } catch (err) {
      await fsp.unlink(tmpPath).catch(() => undefined);
      throw err;
    }
  }

  public async writeChunk(
    tempSessionKey: string,
    chunkIndex: number,
    data: Buffer,
  ): Promise<void> {
    const chunkKey = `chunks/${normalizeObjectKey(tempSessionKey)}/part-${String(chunkIndex).padStart(6, '0')}`;
    const chunkPath = this.resolveSafePath(chunkKey);
    await fsp.mkdir(path.dirname(chunkPath), { recursive: true });
    await fsp.writeFile(chunkPath, data);
  }

  public async assembleChunks(
    tempSessionKey: string,
    totalChunks: number,
    targetObjectKey: string,
  ): Promise<StoredObjectResult> {
    const targetPath = this.resolveSafePath(targetObjectKey);
    await fsp.mkdir(path.dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
    const writeStream = fs.createWriteStream(tmpPath);
    const hash = crypto.createHash('sha256');
    let sizeBytes = 0;
    const headerChunks: Buffer[] = [];
    let headerCaptured = 0;

    try {
      for (let idx = 0; idx < totalChunks; idx += 1) {
        const chunkKey = `chunks/${normalizeObjectKey(tempSessionKey)}/part-${String(idx).padStart(6, '0')}`;
        const chunkPath = this.resolveSafePath(chunkKey);
        await new Promise<void>((resolve, reject) => {
          const rs = fs.createReadStream(chunkPath);
          rs.on('data', (chunk: Buffer | string) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            sizeBytes += buf.length;
            hash.update(buf);
            if (headerCaptured < 512) {
              const slice = buf.subarray(0, 512 - headerCaptured);
              headerChunks.push(slice);
              headerCaptured += slice.length;
            }
            if (!writeStream.write(buf)) {
              rs.pause();
            }
          });
          const onDrain = () => rs.resume();
          writeStream.once('drain', onDrain);
          rs.on('error', (e) => {
            writeStream.off('drain', onDrain);
            reject(e);
          });
          rs.on('end', () => {
            writeStream.off('drain', onDrain);
            resolve();
          });
        });
      }

      await new Promise<void>((resolve, reject) => {
        writeStream.on('error', reject);
        writeStream.on('finish', resolve);
        writeStream.end();
      });

      await fsp.rename(tmpPath, targetPath);
      await this.cleanupTempChunks(tempSessionKey);

      return {
        sizeBytes,
        sha256: hash.digest('hex'),
        headerBytes: Buffer.concat(headerChunks),
      };
    } catch (err) {
      await fsp.unlink(tmpPath).catch(() => undefined);
      throw err;
    }
  }

  public async cleanupTempChunks(tempSessionKey: string): Promise<void> {
    const dirPath = this.resolveSafePath(`chunks/${normalizeObjectKey(tempSessionKey)}`);
    await fsp.rm(dirPath, { recursive: true, force: true }).catch(() => undefined);
  }

  public async openReadStream(objectKey: string): Promise<Readable> {
    const targetPath = this.resolveSafePath(objectKey);
    try {
      await fsp.access(targetPath, fs.constants.R_OK);
    } catch {
      throw new NotFoundError('Stored file payload could not be located.');
    }
    return fs.createReadStream(targetPath);
  }

  public async readHeadBytes(objectKey: string, maxBytes: number): Promise<Buffer> {
    const targetPath = this.resolveSafePath(objectKey);
    const handle = await fsp.open(targetPath, 'r');
    try {
      const buf = Buffer.alloc(maxBytes);
      const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
      return buf.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  public async computeSha256(objectKey: string): Promise<string> {
    const stream = await this.openReadStream(objectKey);
    return new Promise<string>((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('error', reject);
      stream.on('end', () => resolve(hash.digest('hex')));
    });
  }

  public async deleteObject(objectKey: string): Promise<void> {
    const targetPath = this.resolveSafePath(objectKey);
    await fsp.unlink(targetPath).catch(() => undefined);
  }

  public async objectExists(objectKey: string): Promise<boolean> {
    const targetPath = this.resolveSafePath(objectKey);
    try {
      await fsp.access(targetPath, fs.constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * S3-compatible / GCS XML Cloud Object Storage adapter.
 * Never fakes storage when cloud credentials are not configured.
 */
export class CloudObjectStorageProvider implements StorageProvider {
  public readonly kind: StorageProviderKind = 'cloud_object';
  public readonly bucketName: string | null;

  constructor() {
    const env = getServerEnv();
    this.bucketName = env.storageBucket || null;
  }

  private assertConfigured() {
    const env = getServerEnv();
    if (!env.isCloudObjectStorageConfigured) {
      throw new AppError(
        'Cloud object storage adapter is selected, but STORAGE_BUCKET, STORAGE_ENDPOINT, STORAGE_ACCESS_KEY_ID, and STORAGE_SECRET_ACCESS_KEY are not configured.',
        501,
        'INTEGRATION_NOT_CONFIGURED',
      );
    }
    return env;
  }

  private signS3Request(input: {
    method: 'PUT' | 'GET' | 'HEAD' | 'DELETE';
    objectKey: string;
    payloadHash: string;
    contentType?: string;
  }): { url: string; headers: Record<string, string> } {
    const env = this.assertConfigured();
    const cleanedKey = normalizeObjectKey(input.objectKey);
    const endpoint = new URL(env.storageEndpoint.replace(/\/+$/, ''));
    const canonicalUri = `/${encodeURIComponent(env.storageBucket)}/${cleanedKey
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/')}`;
    const url = `${endpoint.origin}${canonicalUri}`;

    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const host = endpoint.host;
    const region = env.storageRegion || 'europe-west2';
    const service = 's3';

    const headersToSign: Record<string, string> = {
      host,
      'x-amz-content-sha256': input.payloadHash,
      'x-amz-date': amzDate,
    };
    if (input.contentType) {
      headersToSign['content-type'] = input.contentType;
    }

    const sortedKeys = Object.keys(headersToSign).sort();
    const canonicalHeaders = sortedKeys
      .map((k) => `${k}:${headersToSign[k]}\n`)
      .join('');
    const signedHeaders = sortedKeys.join(';');

    const canonicalRequest = [
      input.method,
      canonicalUri,
      '',
      canonicalHeaders,
      signedHeaders,
      input.payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      crypto.createHash('sha256').update(canonicalRequest).digest('hex'),
    ].join('\n');

    const hmac = (key: Buffer | string, val: string) =>
      crypto.createHmac('sha256', key).update(val).digest();
    const kDate = hmac(`AWS4${env.storageSecretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, service);
    const kSigning = hmac(kService, 'aws4_request');
    const signature = crypto
      .createHmac('sha256', kSigning)
      .update(stringToSign)
      .digest('hex');

    const authorization = `AWS4-HMAC-SHA256 Credential=${env.storageAccessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    return {
      url,
      headers: {
        ...headersToSign,
        Authorization: authorization,
      },
    };
  }

  public async putObjectFromBuffer(
    objectKey: string,
    data: Buffer,
    contentType: string,
  ): Promise<StoredObjectResult> {
    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    const signed = this.signS3Request({
      method: 'PUT',
      objectKey,
      payloadHash: sha256,
      contentType,
    });
    const res = await fetch(signed.url, {
      method: 'PUT',
      headers: signed.headers,
      body: new Uint8Array(data),
    });
    if (!res.ok) {
      throw new InternalServerError(
        `Cloud object upload failed (${res.status}).`,
      );
    }
    return {
      sizeBytes: data.length,
      sha256,
      headerBytes: data.subarray(0, 512),
    };
  }

  public async putObjectFromStream(
    objectKey: string,
    stream: Readable,
    contentType: string,
  ): Promise<StoredObjectResult> {
    this.assertConfigured();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return this.putObjectFromBuffer(
      objectKey,
      Buffer.concat(chunks),
      contentType,
    );
  }

  public async writeChunk(
    tempSessionKey: string,
    chunkIndex: number,
    data: Buffer,
  ): Promise<void> {
    await this.putObjectFromBuffer(
      `chunks/${normalizeObjectKey(tempSessionKey)}/part-${String(chunkIndex).padStart(6, '0')}`,
      data,
      'application/octet-stream',
    );
  }

  public async assembleChunks(
    tempSessionKey: string,
    totalChunks: number,
    targetObjectKey: string,
  ): Promise<StoredObjectResult> {
    this.assertConfigured();
    const buffers: Buffer[] = [];
    for (let idx = 0; idx < totalChunks; idx += 1) {
      const partStream = await this.openReadStream(
        `chunks/${normalizeObjectKey(tempSessionKey)}/part-${String(idx).padStart(6, '0')}`,
      );
      for await (const chunk of partStream) {
        buffers.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
    }
    const result = await this.putObjectFromBuffer(
      targetObjectKey,
      Buffer.concat(buffers),
      'application/octet-stream',
    );
    await this.cleanupTempChunks(tempSessionKey);
    return result;
  }

  public async cleanupTempChunks(tempSessionKey: string): Promise<void> {
    this.assertConfigured();
    for (let idx = 0; idx < 500; idx += 1) {
      const key = `chunks/${normalizeObjectKey(tempSessionKey)}/part-${String(idx).padStart(6, '0')}`;
      const exists = await this.objectExists(key);
      if (!exists) break;
      await this.deleteObject(key);
    }
  }

  public async openReadStream(objectKey: string): Promise<Readable> {
    const emptyHash = crypto.createHash('sha256').update('').digest('hex');
    const signed = this.signS3Request({
      method: 'GET',
      objectKey,
      payloadHash: emptyHash,
    });
    const res = await fetch(signed.url, {
      method: 'GET',
      headers: signed.headers,
    });
    if (res.status === 404) {
      throw new NotFoundError('Stored object not found in cloud bucket.');
    }
    if (!res.ok || !res.body) {
      throw new InternalServerError(`Cloud object read failed (${res.status}).`);
    }
    return Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
  }

  public async readHeadBytes(objectKey: string, maxBytes: number): Promise<Buffer> {
    const stream = await this.openReadStream(objectKey);
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(buf);
      total += buf.length;
      if (total >= maxBytes) {
        stream.destroy();
        break;
      }
    }
    return Buffer.concat(chunks).subarray(0, maxBytes);
  }

  public async computeSha256(objectKey: string): Promise<string> {
    const stream = await this.openReadStream(objectKey);
    const hash = crypto.createHash('sha256');
    for await (const chunk of stream) {
      hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return hash.digest('hex');
  }

  public async deleteObject(objectKey: string): Promise<void> {
    const emptyHash = crypto.createHash('sha256').update('').digest('hex');
    const signed = this.signS3Request({
      method: 'DELETE',
      objectKey,
      payloadHash: emptyHash,
    });
    await fetch(signed.url, { method: 'DELETE', headers: signed.headers });
  }

  public async objectExists(objectKey: string): Promise<boolean> {
    const emptyHash = crypto.createHash('sha256').update('').digest('hex');
    const signed = this.signS3Request({
      method: 'HEAD',
      objectKey,
      payloadHash: emptyHash,
    });
    const res = await fetch(signed.url, {
      method: 'HEAD',
      headers: signed.headers,
    });
    return res.ok;
  }
}

export function resolveStorageProvider(overrideKind?: StorageProviderKind): StorageProvider {
  const env = getServerEnv();
  const kind = overrideKind ?? env.storageProvider;
  if (kind === 'cloud_object') {
    return new CloudObjectStorageProvider();
  }
  return new LocalDiskStorageProvider(env.storageLocalDir);
}
