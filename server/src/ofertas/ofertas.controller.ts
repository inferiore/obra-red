import { Body, Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { JwtPayload } from '../auth/jwt-payload.interface';
import { OfertasService } from './ofertas.service';
import { CreateOfertaDto } from './dto/create-oferta.dto';

@UseGuards(JwtAuthGuard)
@Controller('ofertas')
export class OfertasController {
  constructor(private readonly ofertasService: OfertasService) {}

  @Get()
  findBySolicitud(
    @Query('solicitudId') solicitudId: string,
    @Req() req: { user: JwtPayload },
  ) {
    return this.ofertasService.findBySolicitud(solicitudId, req.user);
  }

  @Post()
  crear(@Body() dto: CreateOfertaDto, @Req() req: { user: JwtPayload }) {
    return this.ofertasService.crear(dto, req.user.username);
  }

  // No existe ningún endpoint HTTP público para aceptar una oferta — eso
  // dejaría el pago bypaseable con un solo request. La única forma de que
  // una oferta se acepte es vía el webhook de pago confirmado
  // (PagosService.procesarWebhook llama a OfertasService.aceptar
  // directamente, sin pasar por HTTP).
}
