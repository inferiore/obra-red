import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Pago } from './pago.entity';
import { Oferta } from '../ofertas/oferta.entity';
import { Solicitud } from '../solicitudes/solicitud.entity';
import { OfertasModule } from '../ofertas/ofertas.module';
import { NotificacionesModule } from '../notificaciones/notificaciones.module';
import { PagosService } from './pagos.service';
import { PagosController } from './pagos.controller';
import { PAYMENT_PROVIDER } from './payment-provider.interface';
import { BoldPaymentProvider } from './bold-payment.provider';

@Module({
  imports: [
    TypeOrmModule.forFeature([Pago, Oferta, Solicitud]),
    OfertasModule,
    NotificacionesModule,
  ],
  controllers: [PagosController],
  providers: [
    PagosService,
    { provide: PAYMENT_PROVIDER, useClass: BoldPaymentProvider },
  ],
  exports: [PagosService],
})
export class PagosModule {}
