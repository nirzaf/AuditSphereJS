import { Component,computed,effect,inject,input,output,signal,untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { MAX_PBC_PDF,decodePbcComplete,pbcBinaryHash,type LocalPbcPdf } from '../portal/local-pbc-pdf-contracts';

@Component({
  selector:'audit-staff-local-pbc-pdf',
  imports:[MatButtonModule],
  template:`<section class="panel" aria-label="Exact local reviewer staging">
    <h3>Local PDF review</h3>
    @if(upload();as u){
      <p>{{u.fileName}} · {{u.receivedByteCount}} of {{u.declaredByteCount}} bytes · exact upload revision {{u.revision}}</p>
      <p>SHA-256 <code>{{u.sha256}}</code> · upload <code>{{u.uploadIntentId}}</code></p>
      @if(u.state==='STAGED'){<p>Local staging verified; transfer dispatch is off. Evidence has not been accepted.</p>}
      @if(u.canComplete&&!pending()){
        <label><input type="checkbox" #assent [checked]="reviewed()" [disabled]="busy()" (change)="reviewed.set(assent.checked)" />
          I reviewed the exact local PDF upload, byte count, digest and revision.</label>
        <button matButton type="button" [disabled]="busy()||!ready()||!reviewed()" (click)="complete()">Verify exact local staging</button>
      }
      @if(u.canDownload){
        <button matButton type="button" [disabled]="busy()" (click)="download()">Download verified local PDF</button>
      }
      @if(pending()&&!u.canDownload){<p role="status">Completion may already be retained. Check verified status without sending it again.</p>}
    }@else{<p>No exact local PDF is recorded for this request.</p>}
    <button matButton type="button" [disabled]="busy()" (click)="refreshRequested.emit()">Refresh reviewer upload status</button>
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
  constructor(){
    effect(()=>{
      const scope=this.scope(),epoch=this.session.invalidation(),u=this.upload();
      untracked(()=>{
        this.serial++;this.storage=null;this.ready.set(false);this.pending.set(false);this.busy.set(false);this.reviewed.set(false);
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
    }catch{this.notice.set('Completion recovery storage is unavailable. Nothing was sent.');}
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
        this.notice.set(result.message+' Refresh verified status without re-sending.');
        if(!result.unknown&&result.status!==409){sessionStorage.removeItem(storage);this.pending.set(false);}
        return;
      }
      const ack=decodePbcComplete(result.value,'verified local staging receipt');
      if(ack.uploadIntentId!==u.uploadIntentId||ack.pbcRequestId!==u.pbcRequestId||ack.state!=='STAGED'||
         ack.receivedByteCount!==u.declaredByteCount||ack.revision<=u.revision)throw new Error();
      this.notice.set('Exact local staging verified. Transfer dispatch remains off.');
      this.refreshRequested.emit();
    }catch{if(this.serial===serial)this.notice.set(this.pending()?'Outcome unconfirmed. Refresh verified status without re-sending.':'Could not save recoverable completion state. Nothing was sent.');}
    finally{if(this.serial===serial)this.busy.set(false);}
  }
  async download(){
    const u=this.upload(),scope=this.scope();
    if(!u?.canDownload||u.state!=='STAGED'||u.pbcRequestId!==this.requestId()||!scope||this.busy())return;
    const serial=++this.serial;
    this.busy.set(true);this.notice.set('');
    try{
      const response=await fetch('/api/pbc/uploads/'+u.uploadIntentId+'/download',{credentials:'same-origin',redirect:'error',cache:'no-store'});
      if(this.serial!==serial||this.scope()!==scope||this.upload()!==u)return;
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
      this.notice.set('Verified the saved PDF bytes against the retained digest. No provider transfer or acceptance was recorded.');
    }catch{if(this.serial===serial)this.notice.set('The downloaded bytes could not be verified. No file was saved.');}
    finally{if(this.serial===serial)this.busy.set(false);}
  }
}
