import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Db } from '../db/db.service';
import { CreateDocumentDto, UpdateDocumentDto } from './ai.dto';
import { KnowledgeChunk, chunkText, expandTerms, searchTerms } from './leia.prompt';

const MAX_DOCUMENTS = 200;
const SMALL_BASE_CHUNKS = 6;

export interface DocumentView {
  id: string;
  title: string;
  campaignId: string | null;
  campaignName: string | null;
  active: boolean;
  sourceName: string | null;
  chars: number;
  chunks: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Base de conocimiento de Leia (la «ingesta»): el administrador carga textos, se parten en fragmentos y Leia busca los
 * más parecidos a lo que pregunta la persona. La búsqueda es de texto completo de PostgreSQL (en español y sin
 * importar acentos): no hace falta ningún modelo extra, y solo hay un modelo cargado a la vez.
 */
@Injectable()
export class KnowledgeService {
  constructor(private readonly db: Db) {}

  private readonly select = `
    SELECT d.id, d.title, d.campaign_id AS "campaignId", c.name AS "campaignName", d.active,
           d.source_name AS "sourceName", length(d.content)::int AS chars,
           (SELECT count(*)::int FROM ai_chunks k WHERE k.document_id = d.id) AS chunks,
           d.created_at AS "createdAt", d.updated_at AS "updatedAt"
      FROM ai_documents d LEFT JOIN campaigns c ON c.id = d.campaign_id`;

  async list(): Promise<DocumentView[]> {
    const { rows } = await this.db.query(`${this.select} ORDER BY d.active DESC, d.updated_at DESC`);
    return rows;
  }

  async get(id: string): Promise<DocumentView & { content: string }> {
    const { rows } = await this.db.query(
      `${this.select.replace('d.title,', 'd.title, d.content,')} WHERE d.id = $1`,
      [id],
    );
    if (!rows[0]) throw new NotFoundException('Documento no encontrado');
    return rows[0];
  }

  async create(dto: CreateDocumentDto): Promise<DocumentView> {
    const total = (await this.db.query('SELECT count(*)::int AS n FROM ai_documents')).rows[0].n;
    if (total >= MAX_DOCUMENTS) {
      throw new ConflictException({ outcome: 'TOO_MANY_DOCUMENTS', message: `Se alcanzó el máximo de ${MAX_DOCUMENTS} documentos` });
    }
    const campaignId = await this.checkCampaign(dto.campaignId);
    const content = dto.content.trim();
    if (!content) throw new BadRequestException('El documento está vacío');

    const id = await this.db.tx(async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO ai_documents (title, content, campaign_id, active, source_name)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [dto.title.trim(), content, campaignId, dto.active ?? true, dto.sourceName ?? null],
      );
      await this.writeChunks(tx, rows[0].id, content);
      return rows[0].id as string;
    });
    return this.view(id);
  }

  async update(id: string, dto: UpdateDocumentDto): Promise<DocumentView> {
    const current = await this.get(id);
    const campaignId = dto.campaignId === undefined ? current.campaignId : await this.checkCampaign(dto.campaignId);
    const content = dto.content?.trim();
    if (dto.content !== undefined && !content) throw new BadRequestException('El documento está vacío');

    await this.db.tx(async (tx) => {
      await tx.query(
        `UPDATE ai_documents
            SET title = COALESCE($2, title), content = COALESCE($3, content), campaign_id = $4,
                active = COALESCE($5, active), updated_at = clock_timestamp()
          WHERE id = $1`,
        [id, dto.title?.trim() ?? null, content ?? null, campaignId, dto.active ?? null],
      );
      if (content !== undefined && content !== current.content) {
        await tx.query('DELETE FROM ai_chunks WHERE document_id = $1', [id]);
        await this.writeChunks(tx, id, content);
      }
    });
    return this.view(id);
  }

  async remove(id: string): Promise<void> {
    const { rowCount } = await this.db.query('DELETE FROM ai_documents WHERE id = $1', [id]);
    if (!rowCount) throw new NotFoundException('Documento no encontrado');
  }

  /**
   * Los fragmentos más parecidos a la pregunta, de documentos activos y que apliquen a esa campaña.
   * Busca cualquiera de las palabras (no todas) y ordena por relevancia.
   */
  async search(text: string, campaignId: string | null, limit = 4): Promise<KnowledgeChunk[]> {
    const terms = expandTerms(searchTerms(text));
    if (terms.length) {
      const { rows } = await this.db.query(
        `SELECT d.id AS "documentId", d.title, k.content
           FROM ai_chunks k
           JOIN ai_documents d ON d.id = k.document_id AND d.active
          WHERE k.tsv @@ to_tsquery('spanish', $1)
            AND (d.campaign_id IS NULL OR d.campaign_id = $2)
          ORDER BY ts_rank(k.tsv, to_tsquery('spanish', $1)) DESC, k.id
          LIMIT $3`,
        [terms.join(' | '), campaignId, limit],
      );
      return rows;
    }
    return [];
  }

  /**
   * Extracto para cuando ninguna palabra de la pregunta coincide con el texto (la persona usó otras palabras): si la
   * base aplicable es pequeña, se le entrega completa al modelo, que decide si puede responder; si es grande, no se
   * mandan fragmentos al azar.
   */
  async overview(campaignId: string | null): Promise<KnowledgeChunk[]> {
    const { rows } = await this.db.query(
      `SELECT d.id AS "documentId", d.title, k.content
         FROM ai_chunks k
         JOIN ai_documents d ON d.id = k.document_id AND d.active
        WHERE (d.campaign_id IS NULL OR d.campaign_id = $1)
        ORDER BY d.updated_at DESC, k.position, k.id
        LIMIT $2`,
      [campaignId, SMALL_BASE_CHUNKS + 1],
    );
    return rows.length > SMALL_BASE_CHUNKS ? [] : rows;
  }

  async stats() {
    const { rows } = await this.db.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE active)::int AS active,
              (SELECT count(*)::int FROM ai_chunks) AS chunks FROM ai_documents`,
    );
    return rows[0] as { total: number; active: number; chunks: number };
  }

  // ------------------------------------------------------------------ utilidades

  private async view(id: string): Promise<DocumentView> {
    const { rows } = await this.db.query(`${this.select} WHERE d.id = $1`, [id]);
    return rows[0];
  }

  private async writeChunks(tx: { query: (t: string, p?: unknown[]) => Promise<any> }, documentId: string, content: string) {
    const chunks = chunkText(content);
    if (!chunks.length) return;
    await tx.query(
      `INSERT INTO ai_chunks (document_id, position, content)
       SELECT $1, ord - 1, c FROM unnest($2::text[]) WITH ORDINALITY AS t(c, ord)`,
      [documentId, chunks],
    );
  }

  /** '' o ausente = todas las campañas; si se indica una, debe existir. */
  private async checkCampaign(campaignId: string | undefined): Promise<string | null> {
    if (!campaignId) return null;
    const { rowCount } = await this.db.query('SELECT 1 FROM campaigns WHERE id = $1', [campaignId]);
    if (!rowCount) throw new BadRequestException(`Campaña inexistente: ${campaignId}`);
    return campaignId;
  }
}
