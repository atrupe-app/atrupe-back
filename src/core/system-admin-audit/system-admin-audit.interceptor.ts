import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import {
  SystemAdminAuditService,
  shouldRecord,
} from './system-admin-audit.service';

/**
 * Registra toda escrita (POST, PUT, PATCH, DELETE) feita por um Super Admin,
 * em qualquer rota, depois da resposta (ou do erro), sem segurar a
 * requisição. Global, em app.module.
 */
@Injectable()
export class SystemAdminAuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: SystemAdminAuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest();
    if (!shouldRecord(request.user, request.method)) return next.handle();

    const startedAt = Date.now();
    const action = `${context.getClass().name}.${context.getHandler().name}`;
    const response = context.switchToHttp().getResponse();

    return next.handle().pipe(
      tap({
        next: () =>
          this.audit.record(
            request,
            action,
            response?.statusCode ?? null,
            startedAt,
          ),
        error: (error: unknown) =>
          this.audit.record(
            request,
            action,
            error instanceof HttpException ? error.getStatus() : 500,
            startedAt,
          ),
      }),
    );
  }
}
