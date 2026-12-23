/**
 * The one runtime-specific call in the server: a real pixel decode of JPEG and PNG evidence, which Bun.Image provides.
 * There is no approved Node equivalent, so a runtime without it refuses image evidence. Validation is never skipped.
 * Imports nothing, because the inspection worker thread loads it.
 */
type DecodedImage = {
  metadata(): Promise<{ format: string; width: number; height: number }>;
  resize(width: number, height: number): { png(): { toBuffer(): Promise<Uint8Array> } };
};
export type ImageDecoder = new (bytes: Uint8Array, options: { maxPixels: number }) => DecodedImage;

export const IMAGE_DECODING_UNAVAILABLE =
  'JPEG and PNG evidence cannot be validated on this runtime. Run the API and worker on the pinned Bun runtime.';

/** Declared locally: importing Bun's types would merge its browser globals into the server's Node declarations. */
export function imageDecoder(runtime: object = globalThis): ImageDecoder | undefined {
  return (runtime as { Bun?: { Image?: ImageDecoder } }).Bun?.Image;
}
