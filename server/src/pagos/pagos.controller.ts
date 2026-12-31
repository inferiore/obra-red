import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { JwtPayload } from '../auth/jwt-payload.interface';
import { PagosService } from './pagos.service';
import { BoldEventosService } from './bold-eventos.service';
import { CrearIntentoDto } from './dto/crear-intento.dto';
import { EjecutarPagoDto } from './dto/ejecutar-pago.dto';
import { ResolverManualDto } from './dto/resolver-manual.dto';
import { ConciliarPagoDto } from './dto/conciliar-pago.dto';
import { CrearPagoBotonDto } from './dto/crear-pago-boton.dto';

@Controller('pagos')
export class PagosController {
  constructor(
    private readonly pagosService: PagosService,
    private readonly boldEventos: BoldEventosService,
  ) {}

  @UseGuards(JwtAuthGuard)
  @Post('intentos')
  crearIntento(@Body() dto: CrearIntentoDto, @Req() req: { user: JwtPayload }) {
    return this.pagosService.crearIntento(dto, req.user.username);
  }

  // Alternativa a /intentos detrás de FEATURE_BOTON_PAGOS: el cobro lo hace
  // Bold en su propia UI embebida, acá solo se preparan los datos del botón.
  @UseGuards(JwtAuthGuard)
  @Post('boton')
  crearPagoBoton(
    @Body() dto: CrearPagoBotonDto,
    @Req() req: { user: JwtPayload },
  ) {
    return this.pagosService.crearPagoBoton(dto.ofertaId, req.user.username);
  }

  // Declarada antes de las rutas con `:id` para que 'admin' no se interprete
  // como un id.
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/por-resolver')
  listarPorResolver() {
    return this.pagosService.listarPorResolver();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/por-conciliar')
  listarPorConciliar() {
    return this.pagosService.listarPorConciliar();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/por-solicitud/:solicitudId')
  porSolicitud(@Param('solicitudId') solicitudId: string) {
    return this.pagosService.desgloseAdminPorSolicitud(solicitudId);
  }

  // Solo lectura: consulta a Bold por la referencia del pago y sugiere el
  // desenlace; no cambia nada (el admin decide con resolver-manual/conciliar).
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get(':id/bold')
  obtenerDatosBold(@Param('id') id: string) {
    return this.pagosService.obtenerDatosBold(id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Patch(':id/resolver-manual')
  resolverManual(
    @Param('id') id: string,
    @Body() dto: ResolverManualDto,
    @Req() req: { user: JwtPayload },
  ) {
    return this.pagosService.resolverManual(id, dto.resultado, req.user.username);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Patch(':id/conciliar')
  conciliar(
    @Param('id') id: string,
    @Body() dto: ConciliarPagoDto,
    @Req() req: { user: JwtPayload },
  ) {
    return this.pagosService.conciliar(id, dto, req.user.username);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/ejecutar')
  ejecutarPago(
    @Param('id') id: string,
    @Body() dto: EjecutarPagoDto,
    @Req() req: Request & { user: JwtPayload },
  ) {
    return this.pagosService.ejecutarPago(id, dto, req.user.username, req.ip ?? '');
  }

  @UseGuards(JwtAuthGuard)
  @Get(':id/estado')
  consultarEstado(@Param('id') id: string, @Req() req: { user: JwtPayload }) {
    return this.pagosService.consultarEstado(id, req.user.username);
  }

  // Sin JwtAuthGuard: Bold no manda JWT, se autentica solo por la firma
  // HMAC verificada contra el body crudo (ver bootstrap.ts para `rawBody`).
  // @HttpCode(200): Bold espera 200 (Nest responde 201 por defecto en POST).
  @Post('webhook')
  @HttpCode(200)
  async webhook(
    @Req() req: Request,
    @Headers('x-bold-signature') signature: string,
  ): Promise<{ ok: true }> {
    // Se guarda tal cual llegó ANTES de procesarlo (incluso con firma
    // inválida), y luego se anota cómo terminó. Ver bold-evento.entity.ts.
    const eventoId = await this.boldEventos.registrar(req.rawBody, signature, req.body);
    try {
      const { resultado, pagoId } = await this.pagosService.procesarWebhook(
        req.rawBody,
        signature,
        req.body,
      );
      await this.boldEventos.cerrar(eventoId, { resultado, pagoId, firmaValida: true });
    } catch (err) {
      const firmaInvalida = err instanceof UnauthorizedException;
      await this.boldEventos.cerrar(eventoId, {
        resultado: firmaInvalida ? 'firma_invalida' : 'error',
        firmaValida: !firmaInvalida,
        error: (err as Error).message,
      });
      throw err;
    }
    return { ok: true };
  }

  // Bitácora de los POST recibidos en el webhook (para pruebas y auditoría).
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @Get('admin/bold-eventos')
  listarBoldEventos(@Query('limite') limite?: string) {
    return this.boldEventos.listar(limite ? Number(limite) || 50 : 50);
  }
}
