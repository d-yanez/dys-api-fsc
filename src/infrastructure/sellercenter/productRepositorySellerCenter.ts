import {
  CatalogProductPage,
  CatalogProductSummary,
  ProductCatalogRepository,
  ProductRepository,
} from "../../domain/products/productRepository";
import { Product, ProductAttribute } from "../../domain/products/product";
import { buildSignedUrl, httpGet } from "./sellerCenterClient";
import { logger } from "../logger/logger";
import { env } from "../config/env";
import { XMLParser, XMLValidator } from "fast-xml-parser";

export type SellerCenterProductsErrorCode = "upstream_error" | "malformed_response";

export class SellerCenterProductsError extends Error {
  constructor(
    message: string,
    public readonly code: SellerCenterProductsErrorCode
  ) {
    super(message);
    this.name = "SellerCenterProductsError";
  }
}

function toTrimmedStringOrNull(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "object") {
    return null;
  }
  const str = String(value).trim();
  return str.length > 0 ? str : null;
}

// The catalog parser keeps entities escaped (full 500-product pages exceed the
// parser's entity expansion limit), so only the mapped fields are decoded here.
function decodeXmlEntities(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseNonNegativeInteger(value: unknown): number | undefined {
  const raw = toTrimmedStringOrNull(value);
  if (raw === null) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return undefined;
  }
  return parsed;
}

export class ProductRepositorySellerCenter
  implements ProductRepository, ProductCatalogRepository
{
  private xmlParser: XMLParser;
  private catalogXmlParser: XMLParser;

  constructor() {
    this.xmlParser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "",
    });
    this.catalogXmlParser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "",
      processEntities: false,
      parseTagValue: false,
    });
  }

  async listProducts(offset: number, limit: number): Promise<CatalogProductPage> {
    const { url } = buildSignedUrl({
      Action: "GetProducts",
      Version: "1.0",
      Offset: offset,
      Limit: limit,
    });

    const { status, body } = await httpGet(url);

    if (status !== 200) {
      logger.error(
        { status, bodyLength: body.length },
        "❌ Non-200 response from Seller Center GetProducts"
      );
      throw new SellerCenterProductsError(
        `Seller Center GetProducts HTTP ${status}`,
        "upstream_error"
      );
    }

    const parsed = this.parseCatalogResponse(body);
    const success = parsed.SuccessResponse;
    if (!success || typeof success !== "object" || Array.isArray(success)) {
      const errorMessage = this.extractErrorMessage(parsed);
      throw new SellerCenterProductsError(
        errorMessage ?? "Seller Center GetProducts returned ErrorResponse",
        "upstream_error"
      );
    }

    const successNode = success as Record<string, unknown>;
    const responseBody = successNode.Body;
    if (
      responseBody === null ||
      responseBody === undefined ||
      typeof responseBody !== "object" ||
      Array.isArray(responseBody)
    ) {
      throw new SellerCenterProductsError(
        "Missing Body in Seller Center GetProducts response",
        "malformed_response"
      );
    }
    const bodyNode = responseBody as Record<string, unknown>;

    if (
      !Object.prototype.hasOwnProperty.call(bodyNode, "Products") ||
      bodyNode.Products === null ||
      bodyNode.Products === undefined
    ) {
      throw new SellerCenterProductsError(
        "Missing Products container in Seller Center GetProducts response",
        "malformed_response"
      );
    }

    const productsContainer = bodyNode.Products;
    let productNodes: unknown[] = [];
    let containerTotal: unknown;

    if (typeof productsContainer === "string") {
      if (productsContainer.trim() !== "") {
        throw new SellerCenterProductsError(
          "Invalid Products container in Seller Center GetProducts response",
          "malformed_response"
        );
      }
    } else if (Array.isArray(productsContainer)) {
      productNodes = productsContainer;
    } else if (productsContainer !== null && typeof productsContainer === "object") {
      const container = productsContainer as Record<string, unknown>;
      containerTotal = container.TotalCount;
      const productNode = container.Product;
      if (productNode === null || productNode === undefined || productNode === "") {
        productNodes = [];
      } else if (Array.isArray(productNode)) {
        productNodes = productNode;
      } else if (typeof productNode === "object") {
        productNodes = [productNode];
      } else {
        throw new SellerCenterProductsError(
          "Invalid Product node in Seller Center GetProducts response",
          "malformed_response"
        );
      }
    } else {
      throw new SellerCenterProductsError(
        "Invalid Products container in Seller Center GetProducts response",
        "malformed_response"
      );
    }

    if (productNodes.length > limit) {
      throw new SellerCenterProductsError(
        "Seller Center GetProducts returned more products than requested Limit",
        "malformed_response"
      );
    }

    const products: CatalogProductSummary[] = productNodes.map((node) => {
      if (node === null || typeof node !== "object" || Array.isArray(node)) {
        throw new SellerCenterProductsError(
          "Invalid product node in Seller Center GetProducts response",
          "malformed_response"
        );
      }
      const productNode = node as Record<string, unknown>;
      const sellerSku = decodeXmlEntities(toTrimmedStringOrNull(productNode.SellerSku));
      if (sellerSku === null) {
        throw new SellerCenterProductsError(
          "Seller Center GetProducts product is missing SellerSku",
          "malformed_response"
        );
      }
      const summary: CatalogProductSummary = {
        sellerSku,
        shopSku: decodeXmlEntities(toTrimmedStringOrNull(productNode.ShopSku)),
        status: decodeXmlEntities(toTrimmedStringOrNull(productNode.Status)),
      };
      const name = decodeXmlEntities(toTrimmedStringOrNull(productNode.Name));
      if (name !== null) {
        summary.name = name;
      }
      return summary;
    });

    const head = successNode.Head;
    const headTotal =
      head && typeof head === "object" && !Array.isArray(head)
        ? (head as Record<string, unknown>).TotalCount
        : undefined;
    const total =
      parseNonNegativeInteger(headTotal) ??
      parseNonNegativeInteger(bodyNode.TotalCount) ??
      parseNonNegativeInteger(containerTotal);

    return total === undefined ? { products } : { products, total };
  }

  private parseCatalogResponse(body: string): Record<string, unknown> {
    const trimmed = body.trim();
    if (trimmed.length === 0) {
      throw new SellerCenterProductsError(
        "Empty response from Seller Center GetProducts",
        "malformed_response"
      );
    }

    const looksJson = trimmed.startsWith("{") || trimmed.startsWith("[");
    const parseXml = (): Record<string, unknown> | null => {
      if (XMLValidator.validate(trimmed) !== true) {
        return null;
      }
      try {
        const parsed = this.catalogXmlParser.parse(trimmed) as Record<string, unknown>;
        return parsed && typeof parsed === "object" ? parsed : null;
      } catch {
        return null;
      }
    };
    const parseJson = (): Record<string, unknown> | null => {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        return parsed && typeof parsed === "object" ? parsed : null;
      } catch {
        return null;
      }
    };
    const hasKnownRoot = (value: Record<string, unknown> | null): value is Record<string, unknown> => {
      if (!value) {
        return false;
      }
      return "SuccessResponse" in value || "ErrorResponse" in value;
    };

    const primary = looksJson ? parseJson() : parseXml();
    if (hasKnownRoot(primary)) {
      return primary;
    }

    const fallback = looksJson ? parseXml() : parseJson();
    if (hasKnownRoot(fallback)) {
      return fallback;
    }

    throw new SellerCenterProductsError(
      "Failed to parse Seller Center GetProducts response",
      "malformed_response"
    );
  }

  private extractErrorMessage(parsed: Record<string, unknown>): string | null {
    const errorResponse = parsed.ErrorResponse;
    if (!errorResponse || typeof errorResponse !== "object" || Array.isArray(errorResponse)) {
      return null;
    }
    const head = (errorResponse as Record<string, unknown>).Head;
    if (!head || typeof head !== "object" || Array.isArray(head)) {
      return null;
    }
    const headNode = head as Record<string, unknown>;
    return toTrimmedStringOrNull(headNode.ErrorMessage) ?? toTrimmedStringOrNull(headNode.ErrorCode);
  }

  async getProductBySku(sku: string): Promise<Product | null> {
    const { url } = buildSignedUrl({
      Action: "GetProducts",
      Version: "1.0",
      SkuSellerList: sku,
    });

    const { status, body } = await httpGet(url);

    if (status !== 200) {
      logger.error(
        { status, bodySnippet: body.slice(0, 300) },
        "❌ Non-200 response from Seller Center GetProducts"
      );
      throw new Error(`SellerCenter GetProducts HTTP ${status}`);
    }

    let productsNode: any;

    try {
      const format = (env.scFormat ?? "XML").toUpperCase();

      if (format === "JSON") {
        const parsedJson = JSON.parse(body) as any;
        productsNode = parsedJson?.SuccessResponse?.Body?.Products?.Product;
      } else {
        const parsedXml = this.xmlParser.parse(body) as any;
        productsNode = parsedXml?.SuccessResponse?.Body?.Products?.Product;
      }

      // Fallback: siempre intentar XML si lo anterior no trajo nada
      if (!productsNode) {
        const parsedXml = this.xmlParser.parse(body) as any;
        productsNode = parsedXml?.SuccessResponse?.Body?.Products?.Product;
      }
    } catch (err: any) {
      logger.error(
        { err: err?.message ?? err, bodySnippet: body.slice(0, 600) },
        "❌ Failed to parse Seller Center GetProducts response (JSON/XML)"
      );
      throw new Error(
        "Failed to parse Seller Center GetProducts response (JSON/XML)."
      );
    }

    if (!productsNode) {
      logger.warn(
        {
          sku,
          action: "GetProducts",
          requestedVersion: "1.0",
          bodySnippet: body.slice(0, 400)
        },
        "⚠️ No Product data in Seller Center response"
      );
      return null;
    }

    const productNode = Array.isArray(productsNode) ? productsNode[0] : productsNode;

    // --- ExtraAttributes (si existiera como JSON string plano) ---
    let extraAttrs: any = null;
    if (
      typeof productNode.ExtraAttributes === "string" &&
      productNode.ExtraAttributes.trim() !== ""
    ) {
      try {
        extraAttrs = JSON.parse(productNode.ExtraAttributes);
      } catch {
        extraAttrs = null;
      }
    }

    // --- BusinessUnit principal (Price, SpecialPrice, Stock, Status, etc.) ---
    const buRaw = productNode.BusinessUnits?.BusinessUnit;
    const buNode = Array.isArray(buRaw) ? buRaw[0] : buRaw ?? null;

    // --- ProductData (dimensiones y otros metadatos) ---
    const productDataRaw = productNode.ProductData ?? null;
    const productData =
      productDataRaw && typeof productDataRaw === "object" && !Array.isArray(productDataRaw)
        ? ({ ...(productDataRaw as Record<string, unknown>) } as Record<string, unknown>)
        : null;
    if (productData) {
      const rootColor = productNode.Color != null ? String(productNode.Color).trim() : "";
      const rootTalla = productNode.Talla != null ? String(productNode.Talla).trim() : "";
      if (rootColor !== "" && (productData.Color == null || String(productData.Color).trim() === "")) {
        productData.Color = rootColor;
      }
      if (rootTalla !== "" && (productData.Talla == null || String(productData.Talla).trim() === "")) {
        productData.Talla = rootTalla;
      }
    }

    // --- variationAttributes ---
    const variationAttributes: ProductAttribute[] | null =
      productNode.Variation && typeof productNode.Variation === "object"
        ? Object.entries(productNode.Variation as Record<string, unknown>).map(
            ([name, value]): ProductAttribute => ({
              name,
              value:
                typeof value === "string" ||
                typeof value === "number" ||
                typeof value === "boolean"
                  ? value
                  : value == null
                  ? null
                  : String(value),
            })
          )
        : null;

    // --- Imágenes ---
    const images: string[] | null =
      productNode.Images?.Image != null
        ? Array.isArray(productNode.Images.Image)
          ? productNode.Images.Image
          : [productNode.Images.Image]
        : null;

    // --- Precio y oferta ---
    const price =
      buNode?.Price != null && buNode.Price !== ""
        ? Number(buNode.Price)
        : productNode.Price != null && productNode.Price !== ""
        ? Number(productNode.Price)
        : null;

    const salePrice =
      buNode?.SpecialPrice != null && buNode.SpecialPrice !== ""
        ? Number(buNode.SpecialPrice)
        : productNode.SalePrice != null && productNode.SalePrice !== ""
        ? Number(productNode.SalePrice)
        : null;

    // --- Stock / quantity ---
    const stock =
      buNode?.Stock != null && buNode.Stock !== ""
        ? Number(buNode.Stock)
        : null;

    const quantity =
      productNode.Quantity != null && productNode.Quantity !== ""
        ? Number(productNode.Quantity)
        : stock;

    // --- Dimensiones: primero ProductData, luego campos planos ---
    const packageHeight =
      productData?.PackageHeight != null && productData.PackageHeight !== ""
        ? Number(productData.PackageHeight)
        : productNode.PackageHeight != null &&
          productNode.PackageHeight !== ""
        ? Number(productNode.PackageHeight)
        : null;

    const packageLength =
      productData?.PackageLength != null && productData.PackageLength !== ""
        ? Number(productData.PackageLength)
        : productNode.PackageLength != null &&
          productNode.PackageLength !== ""
        ? Number(productNode.PackageLength)
        : null;

    const packageWidth =
      productData?.PackageWidth != null && productData.PackageWidth !== ""
        ? Number(productData.PackageWidth)
        : productNode.PackageWidth != null &&
          productNode.PackageWidth !== ""
        ? Number(productNode.PackageWidth)
        : null;

    const packageWeight =
      productData?.PackageWeight != null && productData.PackageWeight !== ""
        ? Number(productData.PackageWeight)
        : productNode.PackageWeight != null &&
          productNode.PackageWeight !== ""
        ? Number(productNode.PackageWeight)
        : null;

    // --- Status / QC / tax ---
    const rawStatus =
      buNode?.Status ?? productNode.Status ?? productNode.QCStatus ?? null;

    const taxClass =
      productNode.TaxClass != null && productNode.TaxClass !== ""
        ? String(productNode.TaxClass)
        : null;

    const qcStatus =
      productNode.QCStatus != null && productNode.QCStatus !== ""
        ? String(productNode.QCStatus)
        : null;

    const contentScore =
      productNode.ContentScore != null && productNode.ContentScore !== ""
        ? Number(productNode.ContentScore)
        : null;

    // --- Unir extraAttributes con metadata útil (sin hacer el JSON gigante) ---
    const combinedExtraAttrs =
      productData || buNode || extraAttrs
        ? {
            ...(extraAttrs || {}),
            productData: productData || undefined,
            businessUnit: buNode || undefined,
          }
        : null;

    // 👇 AQUÍ forzamos la conversión a string | null al asignar al Product
    const product: Product = {
      sku: String(productNode.SellerSku ?? productNode.Sku),
      name: productNode.Name ?? null,
      description: productNode.Description ?? null,

      shopSku:
        productNode.ShopSku != null
          ? String(productNode.ShopSku)
          : productNode.SellerSku != null
          ? String(productNode.SellerSku)
          : null,

      brand: productNode.Brand ?? null,
      category: productNode.PrimaryCategory ?? null,
      primaryCategoryId:
        productNode.PrimaryCategoryId != null && productNode.PrimaryCategoryId !== ""
          ? String(productNode.PrimaryCategoryId)
          : null,
      categoryId:
        productNode.PrimaryCategoryId != null && productNode.PrimaryCategoryId !== ""
          ? String(productNode.PrimaryCategoryId)
          : null,

      url: productNode.Url ?? null,
      mainImage: productNode.MainImage ?? (images?.[0] ?? null),

      price,
      salePrice,
      currency: productNode.Currency ?? "CLP",

      quantity,
      stock,

      variationAttributes,

      packageHeight,
      packageLength,
      packageWidth,
      packageWeight,

      images,

      // 🔥 aquí TS ya no se queja
      status:
        rawStatus != null && rawStatus !== "" ? String(rawStatus) : null,

      taxClass,
      qcStatus,
      contentScore,

      extraAttributes: combinedExtraAttrs,
    };

    return product;
  }
}
