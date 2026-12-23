import { IsString } from 'class-validator';

export class CrearPagoBotonDto {
  @IsString()
  ofertaId: string;
}
