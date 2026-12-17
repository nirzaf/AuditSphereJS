import {describe,expect,it} from 'vitest';
import {decode} from '../../core/decode';
import {pbcSimulationState,readPreview,exactScope,type PreviewFields} from './native-simulated-pbc-contracts';

const ids=Array.from({length:6},(_,i)=>'00000000-0000-4000-8000-00000000000'+(i+1));
const [pbcRequestId,engagementId,uploadId,operationId,verificationId,objectId]=ids;
const hashes={contentSha256:'f'.repeat(64),reviewBasis:'b'.repeat(64),requestHash:'a'.repeat(64)};
const common={nativeVerifiedSimulatedTransferOnly:true,externalProviderVerified:false,providerDispatchEnabled:false,
 pbcRequestId,engagementId,uploadId,uploadRevision:'4',contentSha256:hashes.contentSha256,byteCount:50,fileName:'Synthetic source.pdf'};
const proof={operationId,verificationId,objectId,contentSha256:hashes.contentSha256};
const received={...common,state:'RECEIVED',revision:'3',canVerify:false,canReview:true,canAccept:false,verification:proof};
describe('exact simulated PDF review',()=>{
 it('rejects staging disguised as review and rejects external evidence claims',()=>{
  expect(decode(pbcSimulationState,received).state).toBe('RECEIVED');
  for(const patch of [{uploadRevision:4},{uploadRevision:'04'},{uploadRevision:'0'},{verification:null},{verification:{...proof,contentSha256:'0'.repeat(64)}},
    {canAccept:true},{externalProviderVerified:true},{providerDispatchEnabled:true},{fileName:'../download.pdf'}]){
   expect(()=>decode(pbcSimulationState,{...received,...patch})).toThrow();
  }
  expect(()=>decode(pbcSimulationState,{...received,state:'STAGED',revision:'2',verification:null})).toThrow();
 });
 it('never projects a different request and rejects stale or skipped transition pins',()=>{
  const s=decode(pbcSimulationState,received);
  expect(()=>exactScope(s,engagementId,uploadId)).toThrow();
  const fields:PreviewFields={action:'UNDER_REVIEW',requestId:ids[0],expectedRevision:'3',reviewedUploadIntentId:uploadId,
   reviewedUploadRevision:'4',reviewedContentSha256Hex:hashes.contentSha256};
  const preview={...received,...hashes,action:fields.action,requestId:fields.requestId,canProceed:true,
   nextState:'UNDER_REVIEW',nextRevision:'4',nextUploadRevision:'4'};
  expect(readPreview(preview,s,fields).fields).toEqual(fields);
  for(const patch of [{nextState:'ACCEPTED'},{uploadRevision:'5'},{nextRevision:'5'},{uploadId:objectId}]){
   expect(()=>readPreview({...preview,...patch},s,fields)).toThrow();
  }
 });
});
