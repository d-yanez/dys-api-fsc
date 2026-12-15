import {
  ProductCatalogRepository
} from '../../domain/products/productRepository';
import { ProductsPageDto } from '../dtos/productsPageDto';

export class ListProductsUseCase {
  constructor(private readonly repo: ProductCatalogRepository) {}

  async execute(offset: number, limit: number): Promise<ProductsPageDto> {
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new Error('Invalid offset');
    }
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new Error('Invalid limit');
    }

    const page = await this.repo.listProducts(offset, limit);

    return {
      success: true,
      offset,
      limit,
      ...(page.total !== undefined ? { total: page.total } : {}),
      products: page.products
    };
  }
}
