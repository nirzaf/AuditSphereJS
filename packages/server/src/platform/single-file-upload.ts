import { BadRequestException } from '@nestjs/common';
import type { UploadFilePart } from './document-uploads.js';

export type SingleFileRequest = {
  isMultipart(): boolean;
  file(options: { limits: { fileSize: number; files: number; fields: number; parts: number }; throwFileSizeLimit: boolean }): Promise<UploadFilePart | undefined>;
};

/** The one file of a form upload. A body that is no form, or a broken one, is the sender's mistake and never a server error. */
export async function singleFile(request: SingleFileRequest, maxBytes: number, required: string): Promise<UploadFilePart> {
  const part = request.isMultipart()
    ? await request.file({ limits: { fileSize: maxBytes, files: 1, fields: 0, parts: 1 }, throwFileSizeLimit: false }).catch(() => undefined)
    : undefined;
  if (!part) throw new BadRequestException(required);
  return part;
}
