import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PagosService } from './pagos.service';

// Sin lógica propia: solo decide si corre (flag leído en cada corrida, no al
// cargar el módulo; default apagado) y delega en PagosService.
@Injectable()
export class MonitoreoPagosJob {
  private readonly logger = new Logger(MonitoreoPagosJob.name);

  constructor(
    private readonly pagosService: PagosService,
    private readonly configService: ConfigService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async ejecutar(): Promise<void> {
    if (this.configService.get<string>('MONITOREO_PAGOS_ACTIVO') !== 'true') return;
    try {
      const marcados = await this.pagosService.marcarPagosSinConfirmar();
      if (marcados > 0) {
        this.logger.warn(`${marcados} pago(s) marcados como sin_confirmar`);
      }
    } catch (err) {
      this.logger.error(
        'Falló el monitoreo de pagos sin confirmar',
        err instanceof Error ? err.stack : err,
      );
    }
  }
}
