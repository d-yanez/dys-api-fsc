// src/domain/products/productRepository.ts

import { Product } from './product';

export interface ProductRepository {
  getProductBySku(sku: string): Promise<Product | null>;
}

export interface CatalogProductSummary {
  sellerSku: string;
  shopSku: string | null;
  status: string | null;
  /** Product name; omitted when Seller Center returns none. */
  name?: string;
}

export interface CatalogProductPage {
  products: CatalogProductSummary[];
  total?: number;
}

export interface ProductCatalogRepository {
  listProducts(offset: number, limit: number): Promise<CatalogProductPage>;
}