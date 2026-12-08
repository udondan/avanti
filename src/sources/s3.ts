import {
  GetObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import * as path from 'path';
import { verbose, isVerbose } from '../logger';
import { redactUrl } from '../fetch';
import { safeRelativePath, UnsafePathError } from '../extract';

interface S3Result {
  files: Map<string, Buffer>;
}

function parseS3Uri(
  uri: string,
  isDir: boolean,
): { bucket: string; key: string } {
  const match = /^s3:\/\/([^/]+)\/?(.*)$/.exec(uri);
  if (!match) throw new Error(`Invalid S3 URI: ${uri}`);
  const key = match[2];
  if (!isDir && !key) throw new Error(`S3 object key is required: ${uri}`);
  return { bucket: match[1], key };
}

// Downloads one object; `label` is the URI used in log and error output.
async function getObjectBytes(
  client: S3Client,
  bucket: string,
  key: string,
  label: string,
): Promise<Buffer> {
  if (isVerbose()) verbose(`s3 GetObject ${redactUrl(label)}`);
  const response = await client.send(
    new GetObjectCommand({ Bucket: bucket, Key: key }),
  );
  if (!response.Body) throw new Error(`No body returned for ${label}`);
  return Buffer.from(await response.Body.transformToByteArray());
}

async function fetchS3Object(
  client: S3Client,
  bucket: string,
  key: string,
  uri: string,
): Promise<S3Result> {
  const buf = await getObjectBytes(client, bucket, key, uri);
  const filename = path.basename(key) || 'download';
  return { files: new Map([[filename, buf]]) };
}

/**
 * Maps every object key of a listing page to its local path below the prefix
 * before anything is downloaded, so an unsafe key or one that collides with
 * an earlier key after normalisation fails the fetch up front. Folder
 * markers (keys ending in "/") are skipped.
 */
function mapObjectKeys(
  contents: Array<{ Key?: string }>,
  prefix: string,
  seen: Set<string>,
): Array<{ objKey: string; relKey: string }> {
  const objects: Array<{ objKey: string; relKey: string }> = [];
  for (const { Key: objKey } of contents) {
    if (!objKey || objKey.endsWith('/')) continue;
    const suffix = objKey.slice(prefix.length).replace(/^\/+/, '');
    const relKey = safeRelativePath(suffix, 'S3 prefix');
    // Listed keys always extend the prefix, so a key that normalises to
    // nothing (such as "prefix/a/..") would name the target directory itself.
    if (relKey === null) {
      throw new UnsafePathError(
        `S3 prefix contains unsafe entry path "${suffix}" — rejecting to prevent path traversal`,
      );
    }
    if (seen.has(relKey)) {
      throw new Error(
        `S3 prefix contains duplicate path "${relKey}" (object key: "${objKey}")`,
      );
    }
    seen.add(relKey);
    objects.push({ objKey, relKey });
  }
  return objects;
}

async function fetchS3Prefix(
  client: S3Client,
  bucket: string,
  key: string,
  uri: string,
): Promise<S3Result> {
  if (isVerbose()) verbose(`s3 ListObjectsV2 ${redactUrl(uri)}`);
  const files = new Map<string, Buffer>();
  const seen = new Set<string>();
  let continuationToken: string | undefined;
  let isTruncated: boolean;

  do {
    const response = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: key,
        ContinuationToken: continuationToken,
      }),
    );

    const objects = mapObjectKeys(response.Contents ?? [], key, seen);

    const BATCH = 50;
    for (let i = 0; i < objects.length; i += BATCH) {
      await Promise.all(
        objects.slice(i, i + BATCH).map(async ({ objKey, relKey }) => {
          const objUri = `s3://${bucket}/${objKey}`;
          const bytes = await getObjectBytes(client, bucket, objKey, objUri);
          files.set(relKey, bytes);
        }),
      );
    }

    isTruncated = response.IsTruncated ?? false;
    continuationToken = response.NextContinuationToken;
  } while (isTruncated);

  return { files };
}

export async function fetchS3(uri: string): Promise<S3Result> {
  const client = new S3Client({});
  try {
    const isDir = uri.endsWith('/');
    const { bucket, key } = parseS3Uri(uri, isDir);
    return isDir
      ? await fetchS3Prefix(client, bucket, key, uri)
      : await fetchS3Object(client, bucket, key, uri);
  } finally {
    client.destroy();
  }
}
