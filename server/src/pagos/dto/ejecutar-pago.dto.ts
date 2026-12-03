import { Type } from 'class-transformer';
import {
  IsNotEmptyObject,
  IsString,
  ValidateNested,
} from 'class-validator';

export class TarjetaDto {
  @IsString()
  numero: string;

  @IsString()
  vencimiento: string;

  @IsString()
  cvv: string;

  @IsString()
  titular: string;
}

export class EjecutarPagoDto {
  @ValidateNested()
  @Type(() => TarjetaDto)
  tarjeta: TarjetaDto;

  @IsNotEmptyObject()
  deviceFingerprint: Record<string, unknown>;
}
