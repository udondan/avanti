import {
  GetParameterCommand,
  GetParametersByPathCommand,
  SSMClient,
} from '@aws-sdk/client-ssm';
import * as path from 'path';
import { verbose, isVerbose } from '../logger';
import { safeRelativePath } from '../extract';

interface SsmResult {
  files: Map<string, Buffer>;
}

/**
 * Adds a parameter below the path prefix to files, keyed by its name relative
 * to the prefix. Rejects names that escape the prefix or collide with an
 * earlier parameter after normalisation.
 */
function addParameter(
  files: Map<string, Buffer>,
  prefix: string,
  paramName: string,
  value: string,
): void {
  const relKey = safeRelativePath(
    paramName.slice(prefix.length).replace(/^\/+/, ''),
    'SSM path',
  );
  const fileKey = relKey ?? path.basename(paramName);
  if (files.has(fileKey)) {
    throw new Error(
      `SSM path contains duplicate path "${fileKey}" (parameter: "${paramName}")`,
    );
  }
  files.set(fileKey, Buffer.from(value, 'utf8'));
}

export async function fetchSsm(
  name: string,
  region?: string,
): Promise<SsmResult> {
  const client = new SSMClient(region ? { region } : {});
  try {
    if (!name.endsWith('/')) {
      if (isVerbose()) verbose(`ssm GetParameter ${name}`);
      const response = await client.send(
        new GetParameterCommand({ Name: name, WithDecryption: true }),
      );
      const value = response.Parameter?.Value;
      if (value === undefined) {
        throw new Error(`No value returned for SSM parameter ${name}`);
      }
      const filename = path.basename(name) || 'parameter';
      return { files: new Map([[filename, Buffer.from(value, 'utf8')]]) };
    }

    if (isVerbose()) verbose(`ssm GetParametersByPath ${name}`);
    const files = new Map<string, Buffer>();
    let nextToken: string | undefined;

    do {
      const response = await client.send(
        new GetParametersByPathCommand({
          Path: name,
          Recursive: true,
          WithDecryption: true,
          NextToken: nextToken,
        }),
      );

      for (const param of response.Parameters ?? []) {
        if (!param.Name || param.Value === undefined) continue;
        addParameter(files, name, param.Name, param.Value);
      }

      nextToken = response.NextToken;
    } while (nextToken);

    return { files };
  } finally {
    client.destroy();
  }
}
