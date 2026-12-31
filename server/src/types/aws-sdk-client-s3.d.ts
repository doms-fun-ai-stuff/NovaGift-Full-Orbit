/**
 * Minimal types for the one optional dependency of the outbox archival job
 * (server/src/jobs/archive-outbox.ts). The S3 SDK is listed in
 * server/package.json and is only needed by whoever runs that job, so the rest
 * of the server must typecheck without it installed.
 */
declare module '@aws-sdk/client-s3' {
  export interface S3ClientConfig {
    region?: string;
    credentials?: { accessKeyId: string; secretAccessKey: string };
  }

  export class S3Client {
    constructor(config: S3ClientConfig);
    send(command: PutObjectCommand): Promise<unknown>;
  }

  export interface PutObjectCommandInput {
    Bucket: string;
    Key: string;
    Body: unknown;
    ContentType?: string;
    ContentEncoding?: string;
    Metadata?: Record<string, string>;
    [option: string]: unknown;
  }

  export class PutObjectCommand {
    constructor(input: PutObjectCommandInput);
  }
}
