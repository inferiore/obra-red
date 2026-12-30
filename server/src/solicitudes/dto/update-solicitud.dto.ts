import { IsIn, IsInt, IsOptional, IsString, Min } from 'class-validator';
import type { TipoTrabajo } from '../solicitud.entity';

const TIPOS: TipoTrabajo[] = [
  'albanileria',
  'plomeria',
  'electricidad',
  'carpinteria',
  'pintura',
  'soldadura',
  'techado',
  'demolicion',
  'yeso',
  'otro',
];

// PATCH parcial: solo campos de contenido. `id` viene de la ruta y `estado`
// cambia únicamente por los endpoints de acción (/publicar, /cancelar, ...).
export class UpdateSolicitudDto {
  @IsOptional()
  @IsIn(TIPOS)
  tipo?: TipoTrabajo;

  @IsOptional()
  @IsString()
  descripcion?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  presupuesto?: number;

  @IsOptional()
  @IsString()
  ubicacion?: string;
}
