import { Module } from '@nestjs/common';
import { CampaignsController, CatalogController, ProductsController } from './catalog.controller';
import { CatalogService } from './catalog.service';

@Module({
  controllers: [CatalogController, CampaignsController, ProductsController],
  providers: [CatalogService],
  exports: [CatalogService],
})
export class CatalogModule {}
