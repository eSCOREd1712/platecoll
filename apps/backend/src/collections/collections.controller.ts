import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Public } from '../auth/public.decorator';
import { CollectionsService } from './collections.service';
import { CreateInstanceDto, UpdateInstanceDto } from './dto/instance.dto';

interface OwnerRequest {
  user: { id: number };
}

/**
 * Личные коллекции (задача 05): мутации — только владелец (JWT), чужое → 403;
 * публичное чтение GET /api/collections?userId= (@Public). Витрина по типу
 * остаётся в CatalogService.getType и здесь не дублируется.
 */
@Controller('collections')
@UseGuards(JwtAuthGuard)
export class CollectionsController {
  constructor(private readonly collections: CollectionsService) {}

  @Public()
  @Get()
  getCollection(@Query('userId', ParseIntPipe) userId: number) {
    return this.collections.getCollection(userId);
  }

  @Post()
  create(@Body() dto: CreateInstanceDto, @Request() req: OwnerRequest) {
    return this.collections.create(dto, req.user.id);
  }

  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateInstanceDto,
    @Request() req: OwnerRequest,
  ) {
    return this.collections.update(id, dto, req.user.id);
  }

  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number, @Request() req: OwnerRequest) {
    return this.collections.remove(id, req.user.id);
  }
}