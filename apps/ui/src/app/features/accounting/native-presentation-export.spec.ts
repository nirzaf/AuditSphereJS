import { describe,expect,it } from 'vitest';
import { decodeFinalPresentationExport } from './presentation';
const id='bb6fc3b3-7174-4c27-b57a-0019d01324a1',layout='70fc555e-42a4-4dd9-b0ad-43b9b94bba0b';
const valid={presentationRevisionId:id,compositionId:layout,compositionManifestDigest:'a'.repeat(64),layoutVersionId:layout,
  formats:[{format:'pdf',sha256:'b'.repeat(64)},{format:'docx',sha256:'c'.repeat(64)},{format:'xlsx',sha256:'d'.repeat(64)}]};
describe('retained final statement artifact identity',()=>{
  it('accepts only the exact retained three-format manifest or explicit absence',()=>{
    expect(decodeFinalPresentationExport(undefined,'export')).toBeNull();
    expect(decodeFinalPresentationExport(valid,'export')?.formats.map(f=>f.format)).toEqual(['pdf','docx','xlsx']);
    expect(()=>decodeFinalPresentationExport({...valid,formats:valid.formats.slice(0,2)},'export')).toThrow();
    expect(()=>decodeFinalPresentationExport({...valid,formats:[valid.formats[0],valid.formats[0],valid.formats[2]]},'export')).toThrow();
    expect(()=>decodeFinalPresentationExport({...valid,compositionManifestDigest:''},'export')).toThrow();
  });
});
