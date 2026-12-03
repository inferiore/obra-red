import { IsNotEmptyObject, IsString } from 'class-validator';

export class CrearIntentoDto {
  @IsString()
  ofertaId: string;

  @IsNotEmptyObject()
  deviceFingerprint: Record<string, unknown>;
}
