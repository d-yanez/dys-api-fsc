export interface ProductSummaryDto {
  sellerSku: string;
  shopSku: string | null;
  status: string | null;
  name?: string;
}

export interface ProductsPageDto {
  success: true;
  offset: number;
  limit: number;
  total?: number;
  products: ProductSummaryDto[];
}
