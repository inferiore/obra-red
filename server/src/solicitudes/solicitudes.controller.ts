import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { JwtPayload } from '../auth/jwt-payload.interface';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { SolicitudesService } from './solicitudes.service';
import { CreateSolicitudDto } from './dto/create-solicitud.dto';
import { UpdateSolicitudDto } from './dto/update-solicitud.dto';
import { SubirEvidenciasDto } from './dto/subir-evidencias.dto';
import { SolicitarCorreccionDto } from './dto/solicitar-correccion.dto';
import { AbrirDisputaDto } from './dto/abrir-disputa.dto';
import { CancelarSolicitudDto } from './dto/cancelar-solicitud.dto';
import { ResolverDisputaDto } from './dto/resolver-disputa.dto';

@UseGuards(JwtAuthGuard)
@Controller('solicitudes')
export class SolicitudesController {
  constructor(private readonly solicitudesService: SolicitudesService) {}

  @Get()
  findAll(@Req() req: { user: JwtPayload }) {
    return this.solicitudesService.findAll(req.user);
  }

  // Declarado antes de `:id` para que no lo capture GET /solicitudes/:id.
  @Get('motivos-cancelacion')
  motivosCancelacion() {
    return this.solicitudesService.motivosCancelacion();
  }

  @Get(':id')
  findOne(@Param('id') id: string, @Req() req: { user: JwtPayload }) {
    return this.solicitudesService.findOneVisible(id, req.user);
  }

  @Get(':id/codigo-verificacion')
  obtenerCodigoVerificacion(
    @Param('id') id: string,
    @Req() req: { user: JwtPayload },
  ) {
    return this.solicitudesService.obtenerCodigoVerificacion(id, req.user.username);
  }

  @Post()
  crear(@Body() dto: CreateSolicitudDto, @Req() req: { user: JwtPayload }) {
    return this.solicitudesService.crear(dto, {
      username: req.user.username,
      name: req.user.name,
    });
  }

  @Patch(':id/publicar')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('cliente')
  publicar(@Param('id') id: string, @Req() req: { user: JwtPayload }) {
    return this.solicitudesService.publicar(id, req.user.username);
  }

  @Patch(':id/aprobar')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('cliente')
  aprobar(@Param('id') id: string, @Req() req: { user: JwtPayload }) {
    return this.solicitudesService.aprobar(id, req.user.username);
  }

  // 204 sin cuerpo si la solicitud desaparece (borrado físico o soft delete);
  // 200 con la Solicitud si queda en estado `cancelado`.
  @Patch(':id/cancelar')
  async cancelar(
    @Param('id') id: string,
    @Body() dto: CancelarSolicitudDto,
    @Req() req: { user: JwtPayload },
    @Res({ passthrough: true }) res: Response,
  ) {
    const solicitud = await this.solicitudesService.cancelar(id, req.user, dto);
    if (!solicitud) {
      res.status(HttpStatus.NO_CONTENT);
      return;
    }
    return solicitud;
  }

  @Patch(':id/abandonar')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('trabajador')
  abandonar(
    @Param('id') id: string,
    @Body() dto: CancelarSolicitudDto,
    @Req() req: { user: JwtPayload },
  ) {
    return this.solicitudesService.abandonar(id, req.user, dto);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('cliente', 'admin')
  actualizar(
    @Param('id') id: string,
    @Body() dto: UpdateSolicitudDto,
    @Req() req: { user: JwtPayload },
  ) {
    return this.solicitudesService.actualizar(id, dto, req.user);
  }

  @Patch(':id/evidencias')
  subirEvidencias(
    @Param('id') id: string,
    @Body() dto: SubirEvidenciasDto,
    @Req() req: { user: JwtPayload },
  ) {
    return this.solicitudesService.subirEvidencias(id, dto, req.user.username);
  }

  @Patch(':id/evidencia-disputa')
  subirEvidenciaDisputa(
    @Param('id') id: string,
    @Req() req: { user: JwtPayload },
  ) {
    return this.solicitudesService.subirEvidenciaDisputa(id, req.user.username);
  }

  @Patch(':id/solicitar-correccion')
  solicitarCorreccion(
    @Param('id') id: string,
    @Body() dto: SolicitarCorreccionDto,
    @Req() req: { user: JwtPayload },
  ) {
    return this.solicitudesService.solicitarCorreccion(id, dto, req.user.username);
  }

  @Patch(':id/abrir-disputa')
  abrirDisputa(
    @Param('id') id: string,
    @Body() dto: AbrirDisputaDto,
    @Req() req: { user: JwtPayload },
  ) {
    return this.solicitudesService.abrirDisputa(id, dto, req.user.username);
  }

  @Patch(':id/resolver-disputa')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  resolverDisputa(@Param('id') id: string, @Body() dto: ResolverDisputaDto) {
    return this.solicitudesService.resolverDisputa(id, dto.resolucion);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('cliente', 'admin')
  eliminar(@Param('id') id: string, @Req() req: { user: JwtPayload }) {
    return this.solicitudesService.eliminar(id, req.user);
  }
}
