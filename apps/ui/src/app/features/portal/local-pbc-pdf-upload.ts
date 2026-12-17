import { Component,DestroyRef,computed,effect,inject,input,output,signal,untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { MAX_PBC_CHUNK,MAX_PBC_PDF,decodePbcChunk,decodePbcResume,decodePbcStart,pbcBinaryHash,type LocalPbcPdf } from './local-pbc-pdf-contracts';

type Chosen={file:File;sha256:string};
type UploadSummary={id:string;nativeLocalPbcPdfAvailable:boolean;attachmentsAvailable:boolean;canUpload:boolean;localPdfUpload:LocalPbcPdf|null};
const cookie=()=>{
  const prefix='auditsphere_portal_csrf=';
  const values=document.cookie.split(/;\s*/).filter(x=>x.startsWith(prefix));
  if(values.length!==1)return null;
  try{const v=decodeURIComponent(values[0].slice(prefix.length));return /^[a-f0-9]{64}$/.test(v)?v:null;}catch{return null;}
};
@Component({
  selector:'audit-local-pbc-pdf-upload',
  imports:[MatButtonModule],
  template:`@if(context()?.nativeLocalPbcPdfAvailable&&context()?.attachmentsAvailable) {
    <section class="panel" aria-label="Exact local PDF staging">
      <h2>Stage one local PDF</h2>
      <p>Up to 2 MiB. A verified staged file is available only for the assigned reviewer. This does not dispatch a transfer, accept evidence or approve the request.</p>
      @if(context()?.localPdfUpload;as row){
        <h3>{{row.fileName}}</h3><p>{{row.receivedByteCount}} of {{row.declaredByteCount}} bytes recorded locally · SHA-256 <code>{{row.sha256}}</code></p>
        @switch(row.state){
          @case('STAGED'){<p>Reviewer verified local staging. Transfer dispatch is off; evidence has not been accepted.</p>}
          @case('CHUNKING'){ @if(row.receivedByteCount===row.declaredByteCount){<p>All local bytes are recorded. The assigned reviewer must verify them.</p>} }
        }
      }
      @if(context()?.canUpload&&!full()){
        <label>Exact PDF for local staging
          <input #fileInput type="file" aria-label="Exact PDF for local staging" accept="application/pdf,.pdf" [disabled]="busy()" (change)="choose(fileInput)" />
        </label>
        @if(chosen();as c){
          <p>{{c.file.name}} · {{c.file.size}} bytes · SHA-256 <code>{{c.sha256}}</code></p>
          <label><input type="checkbox" #assent [checked]="reviewed()" [disabled]="busy()" (change)="reviewed.set(assent.checked)" />
            I reviewed this exact PDF and request for local staging.</label>
          @if(context()?.localPdfUpload){
            <button matButton type="button" [disabled]="busy()||!reviewed()||!matches()" (click)="resume()">Resume exact verified upload</button>
          }@else{
            <button matButton type="button" [disabled]="busy()||!ready()||!reviewed()||unconfirmed()" (click)="start()">Start reviewed local PDF staging</button>
          }
        }
      }
      <button matButton type="button" [disabled]="busy()" (click)="refreshRequested.emit()">Refresh verified upload status</button>
      @if(unconfirmed()&&!full()){<p role="status">Do not start or repeat the upload. Refresh and resume only the same PDF against the exact retained upload, if it exists.</p>}
      <p aria-live="polite">{{notice()}}</p>
    </section>
  }`,
})
export class LocalPbcPdfUpload {
  readonly requestId=input<string|null>(null);
  readonly context=input<UploadSummary|null>(null);
  readonly refreshRequested=output<void>();
  private readonly api=inject(Api);
  private readonly session=inject(SessionService);
  private readonly scope=computed(()=>{
    const a=this.session.current(),id=this.requestId();
    return id&&a?.staff===false&&a.nativePortalAccount?JSON.stringify([a.firmId,a.userId,a.generation,id]):null;
  });
  readonly chosen=signal<Chosen|null>(null);
  readonly reviewed=signal(false);
  readonly busy=signal(false);
  readonly ready=signal(false);
  readonly unconfirmed=signal(false);
  readonly notice=signal('');
  readonly full=computed(()=>{
    const row=this.context()?.localPdfUpload;
    return !!row&&row.receivedByteCount===row.declaredByteCount;
  });
  readonly matches=computed(()=>{
    const f=this.chosen(),d=this.context(),row=d?.localPdfUpload;
    return !!f&&!!row&&d.id===this.requestId()&&row.pbcRequestId===d.id&&f.file.name===row.fileName&&
      f.file.size===row.declaredByteCount&&f.sha256===row.sha256;
  });
  private storage:string|null=null;
  private operation=0;
  private abort=new AbortController();
  constructor(){
    inject(DestroyRef).onDestroy(()=>{this.operation++;this.abort.abort();});
    effect(()=>{
      const scope=this.scope(),epoch=this.session.invalidation();
      untracked(()=>{
        this.abort.abort();this.abort=new AbortController();this.operation++;
        this.busy.set(false);this.ready.set(false);this.chosen.set(null);this.reviewed.set(false);this.unconfirmed.set(false);
        this.notice.set('');this.storage=null;
        if(scope)void this.restore(scope,epoch);
      });
    });
    effect(()=>{
      const data=this.context();
      if(data?.localPdfUpload&&data.localPdfUpload.pbcRequestId===data.id&&data.localPdfUpload.receivedByteCount===data.localPdfUpload.declaredByteCount)
        untracked(()=>{this.unconfirmed.set(false);this.clearUnknown();});
    });
  }
  private clearUnknown(){try{if(this.storage)sessionStorage.removeItem(this.storage);}catch{}}
  private async restore(scope:string,epoch:number){
    const fingerprint=await pbcBinaryHash(new TextEncoder().encode('native-local-pbc-pdf:'+scope).buffer as ArrayBuffer);
    if(scope!==this.scope()||epoch!==this.session.invalidation())return;
    try{
      this.storage='native-local-pbc-pdf:'+fingerprint;
      this.unconfirmed.set(sessionStorage.getItem(this.storage)==='pending');
      this.ready.set(true);
    }catch{this.notice.set('Upload recovery storage is unavailable. Nothing was sent.');}
  }
  async choose(input:HTMLInputElement){
    if(this.busy())return;
    const serial=++this.operation,file=input.files?.[0];
    this.reviewed.set(false);this.chosen.set(null);
    if(!file)return;
    if(file.type!=='application/pdf'||file.size<8||file.size>MAX_PBC_PDF||file.name.includes('..')||
      !/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,111}\.pdf$/i.test(file.name)){
      input.value='';this.notice.set('Select one PDF under 2 MiB with a simple .pdf filename.');return;
    }
    try{
      const bytes=await file.arrayBuffer(),sha256=await pbcBinaryHash(bytes);
      if(this.operation!==serial)return;
      if(new TextDecoder().decode(bytes.slice(0,5))!=='%PDF-'){this.notice.set('The selected bytes do not begin with a PDF header.');input.value='';return;}
      this.chosen.set({file,sha256});this.notice.set('');
    }catch{if(this.operation===serial){this.notice.set('The selected PDF could not be read. Nothing was sent.');input.value='';}}
  }
  async start(){await this.send(false);}
  async resume(){await this.send(true);}
  private async send(resume:boolean){
    const d=this.context(),row=d?.localPdfUpload,c=this.chosen(),id=this.requestId(),storage=this.storage;
    if(!id||d?.id!==id||!d.nativeLocalPbcPdfAvailable||!d.attachmentsAvailable||!d.canUpload||
      !c||!storage||!this.ready()||!this.reviewed()||this.busy()||this.full()||
      (resume?(!row||!this.matches()):!!row||this.unconfirmed()))return;
    const serial=++this.operation;
    const valid=()=>serial===this.operation&&!this.abort.signal.aborted;
    this.busy.set(true);this.reviewed.set(false);this.notice.set('');
    try{
      sessionStorage.setItem(storage,'pending');
      this.unconfirmed.set(true);
      const endpoint='/api/ui/portal/requests/'+id+'/uploads';
      const identity={fileName:c.file.name,byteCount:String(c.file.size),sha256:c.sha256};
      const ack=await this.api.command(resume?endpoint+'/'+row!.uploadIntentId+'/resume':endpoint,
        resume?identity:{...identity,contentType:'application/pdf',requestId:crypto.randomUUID()});
      if(!valid())return;
      if(!ack.ok){
        this.notice.set(ack.message+' Refresh and use only the same verified upload.');return;
      }
      const status=resume?decodePbcResume(ack.value,'resume'):decodePbcStart(ack.value,'start');
      if(status.pbcRequestId!==id||!status.revision||status.receivedByteCount>c.file.size||
         (resume&&(status.uploadIntentId!==row!.uploadIntentId||status.receivedByteCount<row!.receivedByteCount))||
         (!resume&&(status.state!=='STARTED'||status.receivedByteCount!==0)))throw new Error();
      if(status.state==='STAGED'||status.receivedByteCount===c.file.size){
        this.notice.set('The exact upload has all bytes. Refresh verified status; do not upload again.');return;
      }
      const first='nextChunkIndex' in status?status.nextChunkIndex:0;
      if(typeof first!=='number'||!Number.isSafeInteger(first)||first<0||
         first+Math.ceil((c.file.size-status.receivedByteCount)/524288)>16)throw new Error();
      await this.chunks(c,status.uploadIntentId,status.capability,status.receivedByteCount,first,valid);
      if(!valid())return;
      this.clearUnknown();this.unconfirmed.set(false);this.notice.set('All local bytes have been recorded. Refresh for verified status; the assigned reviewer still needs to verify staging.');
      this.refreshRequested.emit();
    }catch{if(valid())this.notice.set('The outcome is not confirmed. Refresh and resume only the same PDF against the exact retained upload.');}
    finally{if(valid())this.busy.set(false);}
  }
  private async chunks(c:Chosen,uploadId:string,capability:string,offset:number,nextChunkIndex:number,valid:()=>boolean){
    for(let position=offset,index=nextChunkIndex;position<c.file.size;index++){
      const bytes=await c.file.slice(position,Math.min(position+MAX_PBC_CHUNK,c.file.size)).arrayBuffer();
      const digest=await pbcBinaryHash(bytes),csrf=cookie();
      if(!valid())return;
      if(!csrf)throw new Error('Portal session changed');
      const response=await fetch('/api/pbc/uploads/'+uploadId+'/chunks/'+index,{method:'POST',credentials:'same-origin',redirect:'error',
        signal:this.abort.signal,headers:{'Content-Type':'application/octet-stream','X-CSRF-Token':csrf,
          'X-Upload-Offset':String(position),'X-Content-SHA256':digest,'X-Pbc-Upload-Capability':capability},body:bytes});
      if(!valid())return;
      if(!response.ok)throw new Error('Upload receipt unavailable');
      const receipt=decodePbcChunk(await response.json(),'chunk receipt');
      if(receipt.uploadId!==uploadId||receipt.chunkIndex!==index||receipt.offset!==position||receipt.byteCount!==bytes.byteLength||
         receipt.state!=='CHUNKING')throw new Error('Chunk receipt differs');
      position+=bytes.byteLength;
    }
  }
}
