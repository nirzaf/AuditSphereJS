import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { guidPattern } from './contracts';
import { SessionService } from './session';
/** Navigation aid; all portal endpoints independently authorize current client scope and participation. */
export const clientGuard: CanActivateFn = async route => {
  const session = inject(SessionService);
  const router = inject(Router);
  if (!(await session.refresh())) return false;
  const actor = session.current();
  if (!actor) return false;
  if (actor.staff) return router.createUrlTree(['/app']);
  // Saved request links predate the native portal's reviewed text and upload workflow.
  if (actor.nativePortalAccount && route.routeConfig?.path === 'portal/requests/:id') {
    const id = route.paramMap.get('id');
    return id && guidPattern.test(id) ? router.createUrlTree(['/portal/text-requests', id.toLowerCase()]) : router.createUrlTree(['/portal']);
  }
  return true;
};
