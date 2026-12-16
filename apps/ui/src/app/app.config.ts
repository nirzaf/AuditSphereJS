import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withInMemoryScrolling } from '@angular/router';
import { type HttpInterceptorFn, provideHttpClient, withInterceptors, withXsrfConfiguration } from '@angular/common/http';
import { routes } from './app.routes';

const portalCsrf: HttpInterceptorFn = (request, next) => {
  if (request.method !== 'POST' || !(request.url.startsWith('/api/ui/portal/') || request.url === '/api/v1/portal/auth/logout'))
    return next(request);
  const csrf = /(?:^|;\s*)auditsphere_portal_csrf=([a-f0-9]{64})(?:;|$)/.exec(document.cookie)?.[1];
  return next(csrf ? request.clone({ setHeaders: { 'X-CSRF-Token': csrf } }) : request);
};

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withInMemoryScrolling({ anchorScrolling: 'enabled', scrollPositionRestoration: 'enabled' })),
    provideHttpClient(
      withInterceptors([portalCsrf]),
      withXsrfConfiguration({ cookieName: 'XSRF-TOKEN', headerName: 'X-XSRF-TOKEN' }),
    ),
  ],
};
