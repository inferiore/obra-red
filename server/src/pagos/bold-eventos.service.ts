import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BoldEvento, ResultadoBoldEvento } from './bold-evento.entity';

const texto = (v: unknown): string | null =>
  typeof v === 'string' && v.length > 0 ? v : null;

// Bitácora del webhook de Bold. Ningún fallo de aquí puede tumbar el webhook:
// si guardar falla se registra en el log y el procesamiento sigue igual.
@Injectable()
export class BoldEventosService {
  private readonly logger = new Logger(BoldEventosService.name);

  constructor(
    @InjectRepository(BoldEvento)
    private readonly repo: Repository<BoldEvento>,
  ) {}

  async registrar(
    rawBody: Buffer | undefined,
    firma: string | undefined,
    payload: any,
  ): Promise<string | null> {
    try {
      const cuerpo = rawBody ? rawBody.toString('utf8') : JSON.stringify(payload ?? null);
      const guardado = await this.repo.save(
        this.repo.create({
          tipo: texto(payload?.type),
          paymentId: texto(payload?.data?.payment_id),
          referencia: texto(payload?.data?.metadata?.reference),
          firma: texto(firma),
          cuerpo,
          resultado: 'recibido',
        }),
      );
      return guardado.id;
    } catch (err) {
      this.logger.error(`No se pudo guardar el evento de Bold: ${(err as Error).message}`);
      return null;
    }
  }

  async cerrar(
    id: string | null,
    datos: {
      resultado: ResultadoBoldEvento;
      firmaValida: boolean;
      pagoId?: string | null;
      error?: string | null;
    },
  ): Promise<void> {
    if (!id) return;
    try {
      await this.repo.update(
        { id },
        {
          resultado: datos.resultado,
          firmaValida: datos.firmaValida,
          pagoId: datos.pagoId ?? null,
          error: datos.error ?? null,
        },
      );
    } catch (err) {
      this.logger.error(`No se pudo actualizar el evento de Bold ${id}: ${(err as Error).message}`);
    }
  }

  // Últimos eventos, del más nuevo al más viejo (vista de admin para pruebas).
  listar(limite = 50): Promise<BoldEvento[]> {
    return this.repo.find({
      order: { recibidoEn: 'DESC' },
      take: Math.min(Math.max(limite, 1), 200),
    });
  }
}
