'use strict';
/** Every GraphQL document the app sends to Shopify (Admin API 2026-04). */

const PRODUCT_FIELDS = `
  fragment ProductFields on Product {
    id title handle description descriptionHtml status vendor productType tags
    createdAt updatedAt totalInventory
    options { id name position optionValues { id name } }
    variants(first: 10) {
      pageInfo { hasNextPage }
      nodes { id title sku price compareAtPrice inventoryQuantity inventoryItem { id tracked } }
    }
  }`;

const LIST_PRODUCTS = `
  query ListProducts($first: Int!, $after: String, $query: String) {
    products(first: $first, after: $after, query: $query, sortKey: UPDATED_AT, reverse: true) {
      nodes { ...ProductFields }
      pageInfo { hasNextPage hasPreviousPage startCursor endCursor }
    }
  }${PRODUCT_FIELDS}`;

const GET_PRODUCT = `
  query GetProduct($id: ID!) { product(id: $id) { ...ProductFields } }${PRODUCT_FIELDS}`;

// scope: write_products
const PRODUCT_CREATE = `
  mutation ProductCreate($product: ProductCreateInput!) {
    productCreate(product: $product) {
      product { id }
      userErrors { field message code }
    }
  }`;

const PRODUCT_UPDATE = `
  mutation ProductUpdate($product: ProductUpdateInput!) {
    productUpdate(product: $product) {
      product { id }
      userErrors { field message }
    }
  }`;

const VARIANTS_BULK_UPDATE = `
  mutation VariantsBulkUpdate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkUpdate(productId: $productId, variants: $variants) {
      productVariants { id }
      userErrors { field message code }
    }
  }`;

const VARIANTS_BULK_CREATE = `
  mutation VariantsBulkCreate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkCreate(productId: $productId, variants: $variants) {
      productVariants { id }
      userErrors { field message code }
    }
  }`;

const PRODUCT_DELETE_ON_FAILURE = `
  mutation ProductDelete($input: ProductDeleteInput!) {
    productDelete(input: $input) { deletedProductId userErrors { field message } }
  }`;

/** Resolves inventory item ids for variants (used when a caller supplies variantId instead of inventoryItemId). */
const VARIANT_INVENTORY_ITEMS = `
  query VariantInventoryItems($ids: [ID!]!) {
    nodes(ids: $ids) { ... on ProductVariant { id inventoryItem { id tracked } } }
  }`;

const LOCATIONS = `
  query Locations { locations(first: 5, includeInactive: false) { nodes { id name isActive } } }`;

const INVENTORY_LEVELS = `
  query InventoryLevels($ids: [ID!]!, $locationId: ID!) {
    nodes(ids: $ids) {
      ... on InventoryItem {
        id
        inventoryLevel(locationId: $locationId) { id quantities(names: ["available"]) { name quantity } }
      }
    }
  }`;

// 2026-04: `changeFromQuantity` is mandatory on every entry (null = skip compare) and @idempotent(key:) is required.
// scope: write_inventory
const INVENTORY_SET = `
  mutation InventorySet($input: InventorySetQuantitiesInput!, $key: String!) {
    inventorySetQuantities(input: $input) @idempotent(key: $key) {
      inventoryAdjustmentGroup { id reason changes { name delta quantityAfterChange item { id } location { id } } }
      userErrors { field message code }
    }
  }`;

const INVENTORY_ACTIVATE = `
  mutation InventoryActivate($inventoryItemId: ID!, $locationId: ID!) {
    inventoryActivate(inventoryItemId: $inventoryItemId, locationId: $locationId) {
      inventoryLevel { id }
      userErrors { field message }
    }
  }`;

const WEBHOOK_CREATE = `
  mutation WebhookCreate($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
    webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) {
      webhookSubscription { id topic uri }
      userErrors { field message }
    }
  }`;

module.exports = {
  LIST_PRODUCTS, GET_PRODUCT, PRODUCT_CREATE, PRODUCT_UPDATE, VARIANTS_BULK_UPDATE, VARIANTS_BULK_CREATE,
  PRODUCT_DELETE_ON_FAILURE, VARIANT_INVENTORY_ITEMS, LOCATIONS, INVENTORY_LEVELS, INVENTORY_SET, INVENTORY_ACTIVATE, WEBHOOK_CREATE,
};
