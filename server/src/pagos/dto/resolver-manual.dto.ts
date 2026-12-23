import { IsIn } from 'class-validator';

export class ResolverManualDto {
  @IsIn(['aprobado', 'rechazado'])
  resultado: 'aprobado' | 'rechazado';
}
