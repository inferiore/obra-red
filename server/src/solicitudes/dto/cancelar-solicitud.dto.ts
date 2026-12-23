import { IsOptional, IsString, MaxLength } from 'class-validator';

// Body de PATCH /solicitudes/:id/cancelar y /abandonar. La validación del
// motivo según el rol (y el detalle obligatorio con `otro`) la hace el
// servicio con motivos-cancelacion.ts.
export class CancelarSolicitudDto {
  @IsString()
  motivo: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  detalle?: string;
}
