import { ApiDefaultResponse, ApiExcludeController, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import {
  Controller, Get, Inject, Module, Req, Res, ServiceUnavailableException,
  SerializeOptions, StandardSchemaSerializerInterceptor, UseInterceptors,
} from '@nestjs/common';
import { Public, Readiness, OPERATIONAL_METRICS, databasePool, metricsAuthorized, RuntimeModule } from '@auditsphere/server';
import type { OperationalMetrics } from '@auditsphere/server';
import { apiProblemSchema, healthResponseSchema, identityConfigurationSchema, readinessResponseSchema, systemVersionSchema } from '@auditsphere/contracts';

@Public('Liveness and readiness probes; they report service and dependency state only.')
@ApiTags('Health') @ApiDefaultResponse({ standardSchema: apiProblemSchema }) @UseInterceptors(StandardSchemaSerializerInterceptor)
@Controller('health')
class HealthController {
  constructor(private readonly readiness: Readiness) {}

  @Get(['', 'live'])
  @ApiOkResponse({ standardSchema: healthResponseSchema })
  @SerializeOptions({ schema: healthResponseSchema })
  health() { return { status: 'ok', service: 'auditsphere-api' }; }

  @Get('ready')
  @ApiOkResponse({ standardSchema: readinessResponseSchema })
  @SerializeOptions({ schema: readinessResponseSchema })
  async ready() {
    const result = await this.readiness.check();
    if (result.status === 'unready') throw new ServiceUnavailableException({ code: 'DEPENDENCY_NOT_READY', message: 'A required service is unavailable.' });
    return result;
  }
}

@Public('Checks its own scrape bearer token and answers 404 when none is configured.')
@ApiExcludeController()
@Controller('health')
class MetricsController {
  constructor(@Inject(OPERATIONAL_METRICS) private readonly metrics: OperationalMetrics) {}

  @Get('metrics')
  metricsEndpoint(@Req() request: { headers: { authorization?: string } }, @Res() reply: { code(status: number): typeof reply; header(name: string, value: string): typeof reply; type(value: string): typeof reply; send(value?: string): unknown }) {
    const token = process.env.OBSERVABILITY_METRICS_TOKEN;
    if (!token) return reply.code(404).send();
    if (!metricsAuthorized(request.headers.authorization, token)) {
      return reply.code(401).header('www-authenticate', 'Bearer realm="auditsphere-metrics"').send();
    }
    const pool = databasePool;
    return reply.type('text/plain; version=0.0.4; charset=utf-8').header('cache-control', 'no-store').send(this.metrics.render({
      total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, max: pool.options.max ?? 0,
    }));
  }
}

@Public('Reports the service name and version.')
@ApiTags('System') @ApiDefaultResponse({ standardSchema: apiProblemSchema }) @UseInterceptors(StandardSchemaSerializerInterceptor)
@Controller('system')
class SystemController {
  @Get('version')
  @ApiOkResponse({ standardSchema: systemVersionSchema })
  @SerializeOptions({ schema: systemVersionSchema })
  version() { return { service: 'auditsphere-api', version: '0.1.0' }; }
}
@Public('The browser reads the identity provider settings before anyone signs in.')
@ApiTags('Identity')
@ApiDefaultResponse({ standardSchema: apiProblemSchema })
@Controller('identity')
@UseInterceptors(StandardSchemaSerializerInterceptor)
class IdentityController {
  @Get('config')
  @ApiOkResponse({ standardSchema: identityConfigurationSchema })
  @SerializeOptions({ schema: identityConfigurationSchema })
  config() {
    if (process.env.AUTH_PROVIDER !== 'entra' && process.env.NODE_ENV !== 'production') return { provider: 'development' };
    return { provider: 'entra', tenantId: process.env.M365_TENANT_ID, clientId: process.env.ENTRA_BROWSER_CLIENT_ID, scopes: [process.env.ENTRA_BROWSER_API_SCOPE], redirectUri: process.env.ENTRA_BROWSER_REDIRECT_URI };
  }
}

/** Probes, metrics and the public descriptions of the service. */
@Module({ imports: [RuntimeModule], controllers: [HealthController, MetricsController, SystemController, IdentityController] })
export class OperationsModule {}
