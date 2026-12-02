import { IsOptional, IsString } from 'class-validator';

export class SubirEvidenciasDto {
  @IsOptional()
  @IsString()
  nota?: string;
}
