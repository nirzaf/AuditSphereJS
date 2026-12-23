import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AccessPolicyGuard } from './access-policy-guard.js';

/** Applies deny-by-default to every route of the application that imports it. */
@Module({ providers: [{ provide: APP_GUARD, useClass: AccessPolicyGuard }] })
export class AccessModule {}
