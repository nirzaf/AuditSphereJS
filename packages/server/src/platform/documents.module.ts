import { Module } from '@nestjs/common';
import { DocumentDownloadsController } from './document-downloads-controller.js';
import { DocumentTemplatesController } from './document-templates-controller.js';
import { DocumentUploadsController } from './document-uploads-controller.js';

/** Uploads, downloads and templates of stored documents. */
@Module({ controllers: [DocumentUploadsController, DocumentDownloadsController, DocumentTemplatesController] })
export class DocumentsModule {}
