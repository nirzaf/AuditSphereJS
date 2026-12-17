import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Synthetic C09 evidence only. No business signer, archive record, credential, endpoint or issue status.
const domain = 'auditsphere.synthetic.statement-recovery.v1';
const formats = ['docx','pdf','xlsx'] as const;
type Format = typeof formats[number];
type Scope = Readonly<{
  firmId:string; clientId:string; engagementId:string; packageId:string; decisionId:string;
  pinId:string; compositionId:string; compositionDigest:string;
}>;
type File = Readonly<{ format:Format; renderId:string; sha256:string; bytes:Buffer }>;
const hash = (bytes:Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const json = (value:unknown) => Buffer.from(JSON.stringify(value),'utf8');
function identity() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ format:'der', type:'spki' });
  return { fingerprint: hash(der), der, attest:(message:Buffer) => sign(null,message,privateKey) };
}
const publicKey = (der:Buffer) => createPublicKey({ key:der,format:'der',type:'spki' });

export async function exerciseSyntheticRecovery(scope:Scope, files:readonly File[]) {
  assert.equal(files.length, formats.length);
  const ordered = formats.map(format => {
    const file = files.find(entry => entry.format===format);
    assert.ok(file);
    assert.ok(file.bytes.length>0);
    assert.equal(hash(file.bytes), file.sha256);
    return file;
  });
  assert.equal(new Set(ordered.map(f=>f.renderId)).size,formats.length);
  const entries = ordered.map(({format,renderId,sha256,bytes}) => ({format,renderId,sha256,size:bytes.length}));
  const signer = identity(), issuer = identity();
  assert.notEqual(signer.fingerprint,issuer.fingerprint);
  // Trusted inputs stay outside the exported directory. A replacement key in the package cannot establish trust.
  const signedPayload = (expected:Scope,fingerprint:string) => json({domain,kind:'TEST_EXPORT',scope:expected,fingerprint,entries});
  const manifest = signedPayload(scope,signer.fingerprint);
  const signature = signer.attest(manifest);
  const ticket = randomUUID();
  const receiptBytes = (m:Buffer,s:Buffer) => json({domain,kind:'SIMULATED_ISSUE_ONLY',ticket,
    manifestHash:hash(m),signatureHash:hash(s),issuerFingerprint:issuer.fingerprint});
  const receipt = receiptBytes(manifest,signature);
  const receiptSignature = issuer.attest(receipt);
  const archive:Record<string,Buffer> = {
    'export.json':manifest, 'export.sig':signature, 'signer.der':signer.der,
    'receipt.json':receipt, 'receipt.sig':receiptSignature, 'issuer.der':issuer.der,
    ...Object.fromEntries(ordered.map(f=>['statement.'+f.format,f.bytes])),
  };
  const names = Object.keys(archive).sort();
  const indexBytes = (records:Record<string,Buffer>) => json({domain,kind:'TEST_INVENTORY',ticket,
    members:names.map(name=>({name,size:records[name].length,sha256:hash(records[name])}))});
  const inventory = indexBytes(archive);
  const expectedInventoryHash = hash(inventory);
  const root = await mkdtemp(join(tmpdir(),'auditsphere-test-recovery-'));
  const source = join(root,'sealed');
  const write = async (dir:string,name:string,data:Buffer) => writeFile(join(dir,name),data,{flag:'wx',mode:0o600});
  try {
    await mkdir(source,{mode:0o700});
    for (const name of names) await write(source,name,archive[name]);
    await write(source,'inventory.json',inventory);
    const readVerified = async (dir:string,expected:Scope,signerFingerprint:string) => {
      assert.deepEqual((await readdir(dir)).sort(),[...names,'inventory.json'].sort(),'Unexpected inventory');
      const bytes = await readFile(join(dir,'inventory.json'));
      assert.equal(hash(bytes),expectedInventoryHash,'Inventory mismatch');
      const records:Record<string,Buffer> = {};
      // Fixed names, never unchecked file names from an archive.
      for (const name of names) records[name] = await readFile(join(dir,name));
      assert.ok(indexBytes(records).equals(bytes),'Content mismatch');
      const m=records['export.json'],s=records['export.sig'],r=records['receipt.json'];
      assert.equal(hash(records['signer.der']),signerFingerprint,'Untrusted signer');
      assert.ok(m.equals(signedPayload(expected,signerFingerprint)),'Scope mismatch');
      assert.ok(verify(null,m,publicKey(records['signer.der']),s),'Invalid export signature');
      assert.equal(hash(records['issuer.der']),issuer.fingerprint,'Untrusted issuer');
      assert.ok(r.equals(receiptBytes(m,s)),'Receipt mismatch');
      assert.ok(verify(null,r,publicKey(records['issuer.der']),records['receipt.sig']),'Invalid test receipt');
      for (const file of ordered) assert.equal(hash(records['statement.'+file.format]), file.sha256);
      return {records,bytes};
    };
    const restore = async () => {
      const {records,bytes} = await readVerified(source,scope,signer.fingerprint);
      const destination = await mkdtemp(join(root,'isolated-'));
      for (const name of names) await write(destination,name,records[name]);
      await write(destination,'inventory.json',bytes);
      const observed = await readVerified(destination,scope,signer.fingerprint);
      for (const file of ordered) assert.ok(observed.records['statement.'+file.format].equals(file.bytes));
      return destination;
    };
    const dest = await restore();
    await assert.rejects(readVerified(dest,{...scope,firmId:randomUUID()},signer.fingerprint),/Scope mismatch/);
    await assert.rejects(readVerified(dest,{...scope,decisionId:randomUUID()},signer.fingerprint),/Scope mismatch/);
    await assert.rejects(readVerified(dest,scope,issuer.fingerprint),/Untrusted signer/);
    assert.equal(verify(null,receipt,publicKey(signer.der),receiptSignature),false);
    assert.equal(verify(null,manifest,publicKey(issuer.der),signature),false);
    await writeFile(join(dest,'statement.pdf'),Buffer.from('altered fixture'));
    await assert.rejects(readVerified(dest,scope,signer.fingerprint),/Content mismatch/);
    await writeFile(join(source,'receipt.json'),Buffer.from('substituted'));
    await assert.rejects(restore(),/Content mismatch/);
    // A refused restore must not leave a second output behind.
    assert.deepEqual((await readdir(root)).sort(),['sealed',dest.slice(root.length+1)].sort());
  } finally {
    await rm(root,{recursive:true,force:true});
  }
}
