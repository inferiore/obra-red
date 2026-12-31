import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Pago } from './pago.entity';
import { BoldEvento } from './bold-evento.entity';
import { BoldEventosService } from './bold-eventos.service';
import { Oferta } from '../ofertas/oferta.entity';
import { Solicitud } from '../solicitudes/solicitud.entity';
import { OfertasModule } from '../ofertas/ofertas.module';
import { NotificacionesModule } from '../notificaciones/notificaciones.module';
import { PagosService } from './pagos.service';
import { MonitoreoPagosJob } from './monitoreo-pagos.job';
import { PagosController } from './pagos.controller';
import { PAYMENT_PROVIDER } from './payment-provider.interface';
import { BoldPaymentProvider } from './bold-payment.provider';
import { BOTON_PAGO_ADAPTER, BotonPagoAdapter } from './boton-pago.adapter';
import { RealtimeModule } from '../realtime/realtime.module';

@Module({
  imports: [
    RealtimeModule,
    TypeOrmModule.forFeature([Pago, Oferta, Solicitud, BoldEvento]),
    OfertasModule,
    NotificacionesModule,
  ],
  controllers: [PagosController],
  providers: [
    PagosService,
    BoldEventosService,
    MonitoreoPagosJob,
    { provide: PAYMENT_PROVIDER, useClass: BoldPaymentProvider },
    { provide: BOTON_PAGO_ADAPTER, useClass: BotonPagoAdapter },
  ],
  exports: [PagosService],
})
export class PagosModule {}
