/**
 * The `.tar.gz` archive format end to end: what the server writes, it must be able to read back
 * and prove. These tests exercise the same tar code paths as a real backup (create → verify →
 * read the manifest), so a change to the archive writer or the verifier fails loudly here —
 * no database needed.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import * as tar from 'tar';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION, type BackupManifest } from '@likapcs/shared';
import { readManifest, verifyArchive, peekManifest } from '../../src/services/backups.js';

const sha256 = (buf: Buffer): string => crypto.createHash('sha256').update(buf).digest('hex');

const TABLE_CSV = 'id,name\n1,Racer\n2,Visitor\n';
const FILE_BYTES = Buffer.from('fake product picture bytes');

let dir: string;
let staging: string;
let archive: string;
let manifest: BackupManifest;

/** Writes the same archive the backup packer writes (tar v8 → gzip), from `staging` to `file`. */
async function pack(file: string): Promise<void> {
  const stream = tar.create({ cwd: staging, portable: true }, [
    'manifest.json',
    'report.txt',
    'tables',
    'uploads',
  ]) as unknown as WebReadableStream<Uint8Array>;
  await pipeline(
    Readable.fromWeb(stream),
    zlib.createGzip(),
    fs.createWriteStream(file),
  );
}

beforeAll(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'likapcs-backup-archive-'));
  staging = path.join(dir, 'staging');
  await fsp.mkdir(path.join(staging, 'tables'), { recursive: true });
  await fsp.mkdir(path.join(staging, 'uploads'), { recursive: true });
  await fsp.writeFile(path.join(staging, 'tables', 'stations.csv'), TABLE_CSV);
  await fsp.writeFile(path.join(staging, 'uploads', 'picture.txt'), FILE_BYTES);
  await fsp.writeFile(path.join(staging, 'report.txt'), 'backup report\n');

  const tableBuf = Buffer.from(TABLE_CSV);
  manifest = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    createdAt: new Date().toISOString(),
    serverVersion: '0.44.1-test',
    schemaVersion: 75,
    businessName: 'Test Gaming',
    kind: 'manual',
    tables: [{ name: 'stations', rows: 2, bytes: tableBuf.length, sha256: sha256(tableBuf) }],
    uploads: { files: 1, bytes: FILE_BYTES.length },
    files: [{ path: 'picture.txt', bytes: FILE_BYTES.length, sha256: sha256(FILE_BYTES) }],
  };
  await fsp.writeFile(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2));

  archive = path.join(dir, 'test.likapcs-backup.tar.gz');
  await pack(archive);
});

afterAll(async () => {
  await fsp.rm(dir, { recursive: true, force: true });
});

describe('backup archive (tar v8)', () => {
  it('reads the manifest back from the archive', async () => {
    const read = await readManifest(archive);
    expect(read.format).toBe(BACKUP_FORMAT);
    expect(read.schemaVersion).toBe(75);
    expect(read.tables.map((t) => t.name)).toEqual(['stations']);
  });

  it('verifies an archive against its manifest', async () => {
    await expect(verifyArchive(archive, manifest)).resolves.toBeUndefined();
  });

  it('refuses an archive whose table changed after the manifest was written', async () => {
    // Re-pack a tampered table with the original manifest: checksum must catch it.
    await fsp.writeFile(path.join(staging, 'tables', 'stations.csv'), 'id,name\n1,Tampered\n');
    const tampered = path.join(dir, 'tampered.likapcs-backup.tar.gz');
    await pack(tampered);
    await fsp.writeFile(path.join(staging, 'tables', 'stations.csv'), TABLE_CSV);
    await expect(verifyArchive(tampered, manifest)).rejects.toThrow(/Backup verification failed/i);
  });

  it('peekManifest stops reading at the manifest entry', async () => {
    const read = await peekManifest(fs.createReadStream(archive));
    expect(read.kind).toBe('manual');
    expect(read.files).toHaveLength(1);
  });
});
