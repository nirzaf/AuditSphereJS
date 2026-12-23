import { Module } from '@nestjs/common';
import { ClockModule } from './clock.js';
import { db } from './db.js';

export const DATABASE = Symbol('DATABASE');
/** The pooled client. A service receives it by injection and passes each transaction client on explicitly. */
export type Database = typeof db;

/** The database and the clock, for services that take them as constructor arguments. */
@Module({ imports: [ClockModule], providers: [{ provide: DATABASE, useValue: db }], exports: [DATABASE, ClockModule] })
export class DataModule {}
