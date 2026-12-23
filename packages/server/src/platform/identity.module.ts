import { Module } from '@nestjs/common';
import { InternalGuard, InternalIdentityGuard } from './auth.js';
import { InternalIdentityController } from './identity-controller.js';
import { PortalAuthController } from './portal-auth-controller.js';
import { StaffRootController, StaffSessionController, StaffSessionGuard, StaffSignInController } from './staff-session-controller.js';

/** Staff and portal sign-in, sessions and the identity guards. */
@Module({ controllers: [InternalIdentityController, PortalAuthController, StaffRootController, StaffSessionController, StaffSignInController], providers: [InternalGuard, InternalIdentityGuard, StaffSessionGuard] })
export class IdentityModule {}
