import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ActivateProviderDto, CreateProviderDto, UpdateProviderDto } from './providers.dto';
import { ProvidersService } from './providers.service';

/** Gestión de proveedores telefónicos. Solo administrador (el guardia global lo exige por defecto). */
@Controller('providers')
export class ProvidersController {
  constructor(private readonly providers: ProvidersService) {}

  @Get('types')
  types() {
    return this.providers.typeList();
  }

  @Get('changes')
  changes(@Query('limit') limit?: string) {
    return this.providers.changes(limit ? Number(limit) : undefined);
  }

  @Get()
  list() {
    return this.providers.list();
  }

  @Post()
  create(@Body() dto: CreateProviderDto) {
    return this.providers.create(dto);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.providers.get(id);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProviderDto) {
    return this.providers.update(id, dto);
  }

  @Post(':id/activate')
  @HttpCode(200)
  activate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ActivateProviderDto) {
    return this.providers.activate(id, dto.force === true);
  }

  @Post(':id/test')
  @HttpCode(200)
  test(@Param('id', ParseUUIDPipe) id: string) {
    return this.providers.test(id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.providers.remove(id);
  }
}
