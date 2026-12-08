import * as path from 'path';
import { extractArchive, UnsafePathError } from '../../extract';
import { verbose } from '../../logger';
import type { Via } from '../../types';
import {
  cliFallbackAllowed,
  fetchApi,
  isNetworkError,
  statusFallback,
} from '../forge/transport';
import {
  apiHeaders,
  GLAB,
  glabApiBinary,
  projectApiUrl,
  projectEndpoint,
} from './client';

/**
 * Extracts a GitLab repository archive in memory and returns the files below
 * dirPath, keyed by their path relative to it. Only regular file entries are
 * kept, so symlinks in the repository are never followed, and entries that
 * would escape the archive are rejected.
 */
async function extractDirectory(
  buf: Buffer,
  dirPath: string,
): Promise<Map<string, Buffer> | null> {
  let entries: Map<string, Buffer>;
  try {
    entries = await extractArchive(buf, 'archive.tar.gz');
  } catch (e) {
    if (e instanceof UnsafePathError) throw e;
    verbose(`gitlab: archive extraction failed: ${(e as Error).message}`);
    return null;
  }

  const roots = new Set([...entries.keys()].map((p) => p.split('/')[0]));
  if (roots.size !== 1) return null;
  const [root] = roots;
  const dir = path.posix.normalize(`/${dirPath}`).replace(/(^\/+)|(\/+$)/g, '');
  const prefix = dir ? `${root}/${dir}/` : `${root}/`;

  const files = new Map<string, Buffer>();
  for (const [entryPath, content] of entries) {
    if (entryPath.startsWith(prefix)) {
      files.set(entryPath.slice(prefix.length), content);
    }
  }
  return files.size > 0 ? files : null;
}

function archiveSuffix(dirPath: string, ref: string): string {
  return `repository/archive.tar.gz?sha=${encodeURIComponent(ref)}&path=${encodeURIComponent(dirPath)}`;
}

async function fetchDirectoryViaArchiveViaApi(
  project: string,
  dirPath: string,
  ref: string,
  host: string | undefined,
  withCliFallback: boolean,
): Promise<Map<string, Buffer> | null> {
  let res: Response | null;
  try {
    res = await fetchApi(
      GLAB,
      projectApiUrl(project, archiveSuffix(dirPath, ref), host),
      { headers: apiHeaders() },
      withCliFallback,
    );
  } catch (e) {
    if (isNetworkError(e)) return null;
    throw e;
  }
  if (!res || (!res.ok && statusFallback(GLAB, res.status, withCliFallback))) {
    return fetchDirectoryViaArchiveViaCli(project, dirPath, ref, host);
  }
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.length ? extractDirectory(buf, dirPath) : null;
}

export async function fetchDirectoryViaArchive(
  project: string,
  dirPath: string,
  ref: string,
  host?: string,
  transports: Via[] = ['api', 'cli'],
): Promise<Map<string, Buffer> | null> {
  verbose(
    `gitlab: fetching directory via archive: ${project}:${dirPath}@${ref}`,
  );

  if (transports[0] === 'cli') {
    const result = await fetchDirectoryViaArchiveViaCli(
      project,
      dirPath,
      ref,
      host,
    );
    if (result !== null || !transports.includes('api')) return result;
  }

  return fetchDirectoryViaArchiveViaApi(
    project,
    dirPath,
    ref,
    host,
    cliFallbackAllowed(transports),
  );
}

async function fetchDirectoryViaArchiveViaCli(
  project: string,
  dirPath: string,
  ref: string,
  host?: string,
): Promise<Map<string, Buffer> | null> {
  const endpoint = projectEndpoint(project, archiveSuffix(dirPath, ref));
  let res: ReturnType<typeof glabApiBinary>;
  try {
    res = glabApiBinary(endpoint, host);
  } catch {
    return null;
  }
  if (res.status !== 0 || !res.stdout.length) return null;
  return extractDirectory(res.stdout, dirPath);
}
