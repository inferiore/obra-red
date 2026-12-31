import { Transform } from 'class-transformer';
import { IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class ConciliarPagoDto {
  @IsBoolean()
  huboCobro: boolean;

  @IsInt()
  @Min(0)
  montoDevueltoCliente: number;

  @IsInt()
  @Min(0)
  montoPagadoTrabajador: number;

  @IsInt()
  @Min(0)
  montoRetenidoObraRed: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  referencia?: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  nota: string;
}
