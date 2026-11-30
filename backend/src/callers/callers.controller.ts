import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { CreateCallerDto, UpdateCallerDto } from './callers.dto';
import { CallersService } from './callers.service';

/** Administración de llamantes (solo administrador). */
@Controller('callers')
export class CallersController {
  constructor(private readonly callers: CallersService) {}

  @Get()
  list() {
    return this.callers.list();
  }

  @Post()
  create(@Body() dto: CreateCallerDto) {
    return this.callers.create(dto);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.callers.get(id);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCallerDto) {
    return this.callers.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.callers.remove(id);
  }
}
