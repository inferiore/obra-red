import { Module } from '@nestjs/common';
import { EMAIL_PROVIDER } from './email-provider.interface';
import { ResendEmailProvider } from './resend-email.provider';

// Para cambiar de proveedor: nueva clase que implemente EmailProvider y cambiar
// el useClass de esta línea.
@Module({
  providers: [{ provide: EMAIL_PROVIDER, useClass: ResendEmailProvider }],
  exports: [EMAIL_PROVIDER],
})
export class EmailModule {}
