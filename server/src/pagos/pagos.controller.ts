import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { JwtPayload } from '../auth/jwt-payload.interface';
import { PagosService } from './pagos.service';
import { CrearIntentoDto } from './dto/crear-intento.dto';
import { EjecutarPagoDto } from './dto/ejecutar-pago.dto';

@Controller('pagos')
export class PagosController {
  constructor(private readonly pagosService: PagosService) {}

  @UseGuards(JwtAuthGuard)
  @Post('intentos')
  crearIntento(@Body() dto: CrearIntentoDto, @Req() req: { user: JwtPayload }) {
    return this.pagosService.crearIntento(dto, req.user.username);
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
    await this.pagosService.procesarWebhook(req.rawBody, signature, req.body);
    return { ok: true };
  }
}
