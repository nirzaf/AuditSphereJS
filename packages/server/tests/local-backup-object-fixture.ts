import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { CreateBucketCommand, GetObjectCommand, ListBucketsCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GenericContainer, Wait } from 'testcontainers';

const image = 'rustfs/rustfs@sha256:8cc9801755448b71a786705ce76692c77e14936cccd87cf2fc31842e58f4d1ff';

/** An independently started, disposable RustFS target; no application or ambient provider credentials. */
export async function startLocalBackupObjectFixture(bucket: string) {
  const accessKeyId = randomBytes(10).toString('hex');
  const secretAccessKey = randomBytes(24).toString('hex');
  const fixture = await new GenericContainer(image)
    .withEnvironment({ RUSTFS_ACCESS_KEY: accessKeyId, RUSTFS_SECRET_KEY: secretAccessKey, RUSTFS_ADDRESS: ':9000' })
    .withCommand(['/data']).withExposedPorts(9000).withWaitStrategy(Wait.forListeningPorts()).start();
  let client: S3Client | undefined;
  try {
    const host = fixture.getHost();
    assert.ok(['localhost', '127.0.0.1'].includes(host), 'Object recovery requires a local fixture');
    const endpoint = `http://${host}:${fixture.getMappedPort(9000)}`;
    const s3 = client = new S3Client({ endpoint, region: 'us-east-1', forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey } });
    // A mapped port can start accepting connections before RustFS can serve its storage API.
    // Check authenticated read readiness (with the SDK's ordinary bounded retries) before seeding.
    const started = await s3.send(new ListBucketsCommand({}));
    assert.deepEqual(started.Buckets ?? [], [], 'the disposable store starts with no buckets');
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    return {
      id: fixture.getId(),
      environment: { STORAGE_PROVIDER: 'local-s3', S3_ENDPOINT: endpoint, S3_ACCESS_KEY: accessKeyId,
        S3_SECRET_KEY: secretAccessKey, S3_BUCKET: bucket },
      async put(key: string, body: Buffer) {
        await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'text/csv', IfNoneMatch: '*' }));
      },
      async read(key: string) {
        const result = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        assert.ok(result.Body, 'The object must have retained bytes');
        return Buffer.from(await result.Body.transformToByteArray());
      },
      async keys() {
        const result = await s3.send(new ListObjectsV2Command({ Bucket: bucket }));
        assert.notEqual(result.IsTruncated, true, 'A partial inventory cannot prove that a store is clean');
        return (result.Contents ?? []).map(item => item.Key ?? '').sort();
      },
      async stop() { s3.destroy(); await fixture.stop(); },
    };
  } catch (error) {
    client?.destroy();
    await fixture.stop();
    throw error;
  }
}
