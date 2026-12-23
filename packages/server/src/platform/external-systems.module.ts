import { Module } from '@nestjs/common';
import { DOCUMENT_STORAGE, documentStorage } from './document-storage.js';
import { MICROSOFT_GRAPH, microsoftGraph } from './microsoft-graph.js';

/** The external systems a service may be handed: the evidence store and Microsoft Graph. */
@Module({
  providers: [{ provide: DOCUMENT_STORAGE, useValue: documentStorage }, { provide: MICROSOFT_GRAPH, useValue: microsoftGraph }],
  exports: [DOCUMENT_STORAGE, MICROSOFT_GRAPH],
})
export class ExternalSystemsModule {}
