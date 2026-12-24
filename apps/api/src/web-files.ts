import fastifyStatic from '@fastify/static';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

declare module 'fastify' {
  interface FastifyContextConfig { /** A built interface file. It holds no data, so it does not count against the request limits. */ webFile?: true }
}
/** Files with a content hash in their name never change. Everything else is checked again on each visit. */
const HASHED = /-[\w-]{8}\.(?:js|css|woff2?|svg|png|avif)$/;
const cacheOf = (name: string) => HASHED.test(name) ? 'public, max-age=31536000, immutable' : 'no-cache';

/**
 * Serves both built interfaces from the API, so that an installation needs no second web server: the main workspace under
 * /ui, and the client sign-in page and the earlier engagement workspace beside it. `root` holds ui/browser and web/browser,
 * as `bun run build` writes them. Pages an interface knows itself get its index page; a missing file stays missing.
 */
export async function serveWebFiles(app: NestFastifyApplication, root: string): Promise<void> {
  const ui = resolve(root, 'ui/browser'), web = resolve(root, 'web/browser');
  for (const folder of [ui, web]) if (!existsSync(join(folder, 'index.html'))) throw new Error(`WEB_ROOT holds no built interface: ${folder}`);
  await app.register(fastifyStatic, { root: ui, serve: false, dotfiles: 'deny', index: false, cacheControl: false });
  const fastify = app.getHttpAdapter().getInstance(), config = { webFile: true } as const;
  const send = (reply: FastifyReply, folder: string, name: string) => reply.header('cache-control', cacheOf(name)).sendFile(name, folder);
  const files = (folder: string) => new Set(readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(folder.length + 1).replaceAll('\\', '/')));
  const uiFiles = files(ui);
  fastify.get('/ui', { config }, (_request, reply) => reply.redirect('/ui/', 302));
  fastify.get('/ui/*', { config }, (request: FastifyRequest<{ Params: { '*': string } }>, reply) => {
    const name = request.params['*'];
    if (uiFiles.has(name)) return send(reply, ui, name);
    return /\.[a-z0-9]{2,5}$/i.test(name) ? reply.code(404).send() : send(reply, ui, 'index.html');
  });
  for (const name of files(web)) if (name !== 'index.html') fastify.get(`/${name}`, { config }, (_request, reply) => send(reply, web, name));
  // The page where clients sign in, and the earlier engagement workspace. The root address belongs to the main workspace.
  for (const page of ['/portal', '/workspace']) fastify.get(page, { config }, (_request, reply) => send(reply, web, 'index.html'));
}
