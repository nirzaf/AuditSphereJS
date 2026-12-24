import { Component,computed,effect,inject,input,output,signal,untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { MAX_PBC_PDF,decodePbcComplete,pbcBinaryHash,type LocalPbcPdf } from '../portal/local-pbc-pdf-contracts';

@Component({
  selector:'audit-staff-local-pbc-pdf',
  imports:[MatButtonModule],
  template:`<section class="panel" aria-label="Document from the client">
    <h3>Document from the client</h3>
    @if(upload();as u){
      <p>{{u.fileName}} · {{u.receivedByteCount}} of {{u.declaredByteCount}} bytes · SHA-256 <code>{{u.sha256}}</code></p>
      @if(u.decision;as d){
        @if(d.decision==='ACCEPTED'){<p>Accepted as evidence on {{d.decidedAt.slice(0,10)}} and filed with the documents of this engagement.</p>}
        @else{<p>Sent back on {{d.decidedAt.slice(0,10)}}: {{d.reason}} The client can send another document.</p>}
      }@else if(u.state==='STAGED'){<p>The file opens and is complete. Read it, then accept it or send it back.</p>}
      @if(u.canComplete&&!pending()){
        <label><input type="checkbox" #assent [checked]="reviewed()" [disabled]="busy()" (change)="reviewed.set(assent.checked)" />
          The file is complete and belongs to this request.</label>
        <button matButton type="button" [disabled]="busy()||!ready()||!reviewed()" (click)="complete()">Check the file</button>
      }
      @if(u.canDownload){
        <button matButton type="button" [disabled]="busy()" (click)="download()">Download the PDF</button>
      }
      @if(u.canDecide){
        <label>What must the client correct?<textarea aria-label="What must the client correct?" rows="2" maxlength="2000" #why [value]="reason()" [disabled]="busy()" (input)="reason.set(why.value)"></textarea></label>
        <button matButton type="button" [disabled]="busy()" (click)="decide('ACCEPTED')">Accept as evidence</button>
        <button matButton type="button" [disabled]="busy()||reason().trim().length<5" (click)="decide('RETURNED')">Send back to the client</button>
      }
      @if(pending()&&!u.canDownload){<p role="status">The check may already be recorded. Refresh before you repeat it.</p>}
    }@else{<p>The client has not sent a document yet.</p>}
    <button matButton type="button" [disabled]="busy()" (click)="refreshRequested.emit()">Refresh document</button>
    <p aria-live="polite">{{notice()}}</p>
  </section>`,
})
export class StaffLocalPbcPdf {
  readonly requestId=input.required<string>();
  readonly upload=input<LocalPbcPdf|null>(null);
  readonly refreshRequested=output<void>();
  private readonly session=inject(SessionService);
  private readonly api=inject(Api);
  private readonly scope=computed(()=>{
    const a=this.session.current(),u=this.upload();
    return u&&u.pbcRequestId===this.requestId()&&a?.staff?JSON.stringify([a.firmId,a.userId,a.generation,this.requestId(),u.uploadIntentId]):null;
  });
  private storage:string|null=null;
  private serial=0;
  readonly ready=signal(false);
  readonly pending=signal(false);
  readonly busy=signal(false);
  readonly reviewed=signal(false);
  readonly notice=signal('');
  readonly reason=signal('');
  constructor(){
    effect(()=>{
      const scope=this.scope(),epoch=this.session.invalidation(),u=this.upload();
      untracked(()=>{
        this.serial++;this.storage=null;this.ready.set(false);this.pending.set(false);this.busy.set(false);this.reviewed.set(false);this.reason.set('');
        if(scope&&u)void this.restore(scope,epoch,u);
      });
    });
  }
  private async restore(scope:string,epoch:number,u:LocalPbcPdf){
    try{
      const fingerprint=await pbcBinaryHash(new TextEncoder().encode('native-local-pbc-review:'+scope).buffer as ArrayBuffer);
      if(scope!==this.scope()||epoch!==this.session.invalidation()||u!==this.upload())return;
      const key='native-local-pbc-review:'+fingerprint;
      this.storage=key;
      this.pending.set(u.state!=='STAGED'&&sessionStorage.getItem(key)==='pending');
      if(u.state==='STAGED')sessionStorage.removeItem(key);
      this.ready.set(true);
    }catch{this.notice.set('This browser cannot store the state of the check. Nothing was sent.');}
  }
  async complete(){
    const u=this.upload(),scope=this.scope(),storage=this.storage;
    if(!u?.canComplete||!scope||!storage||!this.ready()||this.pending()||this.busy()||!this.reviewed()||
      u.receivedByteCount!==u.declaredByteCount||u.state!=='CHUNKING')return;
    const serial=++this.serial;
    this.busy.set(true);this.reviewed.set(false);this.notice.set('');
    try{
      sessionStorage.setItem(storage,'pending');this.pending.set(true);
      const result=await this.api.command('/api/ui/pbc-uploads/'+u.uploadIntentId+'/complete',{
        declaredSha256:u.sha256,expectedRevision:u.revision,reviewed:true,
      });
      if(this.serial!==serial||this.scope()!==scope)return;
      if(!result.ok){
        this.notice.set(result.message+' Refresh to see the current state.');
        if(!result.unknown&&result.status!==409){sessionStorage.removeItem(storage);this.pending.set(false);}
        return;
      }
      const ack=decodePbcComplete(result.value,'verified local staging receipt');
      if(ack.uploadIntentId!==u.uploadIntentId||ack.pbcRequestId!==u.pbcRequestId||ack.state!=='STAGED'||
         ack.receivedByteCount!==u.declaredByteCount||ack.revision<=u.revision)throw new Error();
      this.notice.set('The file is checked. Read it, then accept it or send it back.');
      this.refreshRequested.emit();
    }catch{if(this.serial===serial)this.notice.set(this.pending()?'The outcome is not confirmed. Refresh to see the current state.':'This browser cannot store the state of the check. Nothing was sent.');}
    finally{if(this.serial===serial)this.busy.set(false);}
  }
  async decide(decision:'ACCEPTED'|'RETURNED'){
    const u=this.upload(),scope=this.scope(),reason=this.reason().trim();
    if(!u?.canDecide||!scope||this.busy()||(decision==='RETURNED'&&reason.length<5))return;
    const serial=++this.serial;
    this.busy.set(true);this.notice.set('');
    const result=await this.api.command('/api/ui/pbc-uploads/'+u.uploadIntentId+'/decision',
      {decision,contentSha256:u.sha256,reviewed:true,...(decision==='RETURNED'&&{reason})});
    if(this.serial!==serial||this.scope()!==scope)return;
    this.busy.set(false);
    this.notice.set(result.ok?decision==='ACCEPTED'?'Accepted and filed.':'Sent back to the client.':result.message);
    if(result.ok||result.unknown||result.status===409)this.refreshRequested.emit();
  }
  async download(){
    const u=this.upload(),scope=this.scope();
    if(!u?.canDownload||u.state!=='STAGED'||u.pbcRequestId!==this.requestId()||!scope||this.busy())return;
    const serial=++this.serial;
    this.busy.set(true);this.notice.set('');
    try{
      const response=await fetch('/api/pbc/uploads/'+u.uploadIntentId+'/download',{credentials:'same-origin',redirect:'error',cache:'no-store'});
      if(this.serial!==serial||this.scope()!==scope||this.upload()!==u)return;
      if(!response.ok){
        const refusal=await response.json() as {message?:unknown};
        if(this.serial!==serial)return;
        if(typeof refusal.message==='string'&&refusal.message){this.notice.set(refusal.message);return;}
      }
      if(!response.ok||response.headers.get('content-type')?.split(';')[0]!=='application/pdf'||
         !/^attachment(?:;|$)/i.test(response.headers.get('content-disposition')??'')||
         response.headers.get('x-pbc-upload-id')!==u.uploadIntentId||response.headers.get('x-content-sha256')!==u.sha256||
         response.headers.get('content-length')!==String(u.declaredByteCount)||u.declaredByteCount>MAX_PBC_PDF)throw new Error();
      const bytes=await response.arrayBuffer();
      const digest=await pbcBinaryHash(bytes);
      if(this.serial!==serial||this.scope()!==scope||this.upload()!==u)return;
      if(bytes.byteLength!==u.declaredByteCount||digest!==u.sha256)throw new Error();
      const url=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'})),a=document.createElement('a');
      a.href=url;a.download=u.fileName;document.body.append(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      this.notice.set('The downloaded file is identical to the one the client sent.');
    }catch{if(this.serial===serial)this.notice.set('The downloaded bytes could not be verified. No file was saved.');}
    finally{if(this.serial===serial)this.busy.set(false);}
  }
}
