import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { Roles } from '../auth/auth.decorators';
import { CreateCatalogItemDto, UpdateCatalogItemDto } from './catalog.dto';
import { CatalogKind, CatalogService } from './catalog.service';

/** Lo activo, para los selectores (simulador de llamadas). */
@Controller('catalog')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  @Roles('admin', 'caller')
  get() {
    return this.catalog.active();
  }
}

/** Gestión de campañas (solo administrador). */
@Controller('campaigns')
export class CampaignsController {
  private readonly kind: CatalogKind = 'campaigns';
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  list() {
    return this.catalog.list(this.kind);
  }

  @Post()
  create(@Body() dto: CreateCatalogItemDto) {
    return this.catalog.create(this.kind, dto);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateCatalogItemDto) {
    return this.catalog.update(this.kind, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string) {
    await this.catalog.remove(this.kind, id);
  }
}

/** Gestión de productos (solo administrador). */
@Controller('products')
export class ProductsController {
  private readonly kind: CatalogKind = 'products';
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  list() {
    return this.catalog.list(this.kind);
  }

  @Post()
  create(@Body() dto: CreateCatalogItemDto) {
    return this.catalog.create(this.kind, dto);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateCatalogItemDto) {
    return this.catalog.update(this.kind, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string) {
    await this.catalog.remove(this.kind, id);
  }
}
