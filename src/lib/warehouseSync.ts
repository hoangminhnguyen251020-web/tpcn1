import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db } from './firebase';
import { clampNum, clampStr } from './validation';
import {
  CatalogProduct,
  ExpiryItem,
  PromotionItem,
  SupplierReturnPolicy,
} from '../types';

export function normalizeWarehouseKey(raw: string | undefined | null): string {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function calcPromoPrice(sellingPrice: number, discountPercent: number): number {
  const cleanSell = Math.max(0, sellingPrice);
  const cleanPct = clampNum(discountPercent, 0, 100);
  return Math.max(0, Math.round(cleanSell * (1 - cleanPct / 100)));
}

export interface WarehouseLookups {
  catalogByCode: Map<string, CatalogProduct>;
  policyBySysSupplier: Map<string, SupplierReturnPolicy>;
  policyBySupplierName: Map<string, SupplierReturnPolicy>;
}

export function buildWarehouseLookups(
  catalogProducts: CatalogProduct[],
  supplierPolicies: SupplierReturnPolicy[]
): WarehouseLookups {
  const catalogByCode = new Map<string, CatalogProduct>();
  for (const prod of catalogProducts) {
    const k = normalizeWarehouseKey(prod.productCode);
    if (k && !catalogByCode.has(k)) catalogByCode.set(k, prod);
  }

  const policyBySysSupplier = new Map<string, SupplierReturnPolicy>();
  const policyBySupplierName = new Map<string, SupplierReturnPolicy>();
  for (const pol of supplierPolicies) {
    const sysKey = normalizeWarehouseKey(pol.systemSupplierName);
    if (sysKey && !policyBySysSupplier.has(sysKey)) {
      policyBySysSupplier.set(sysKey, pol);
    }
    const supKey = normalizeWarehouseKey(pol.supplierName);
    if (supKey && !policyBySupplierName.has(supKey)) {
      policyBySupplierName.set(supKey, pol);
    }
  }

  return { catalogByCode, policyBySysSupplier, policyBySupplierName };
}

export function resolveSupplierAndPolicyFromCatalog(
  catProd: CatalogProduct | undefined,
  lookups: WarehouseLookups
): {
  sysSupplier: string;
  supplierName: string;
  policy: SupplierReturnPolicy | undefined;
} {
  if (!catProd || !catProd.supplierName.trim()) {
    return { sysSupplier: '', supplierName: '', policy: undefined };
  }
  const supKey = normalizeWarehouseKey(catProd.supplierName);
  const matchedPol =
    lookups.policyBySysSupplier.get(supKey) ||
    lookups.policyBySupplierName.get(supKey);
  return {
    sysSupplier: matchedPol?.systemSupplierName || catProd.supplierName.trim(),
    supplierName: catProd.supplierName.trim(),
    policy: matchedPol,
  };
}

export interface PendingFirestoreUpdate {
  id: string;
  payload: Record<string, unknown>;
  signature: string;
}

export function computeExpirySyncUpdates(
  expiryItems: ExpiryItem[],
  lookups: WarehouseLookups
): PendingFirestoreUpdate[] {
  const updates: PendingFirestoreUpdate[] = [];

  for (const item of expiryItems) {
    const catProd = lookups.catalogByCode.get(normalizeWarehouseKey(item.productCode));
    const fromCat = resolveSupplierAndPolicyFromCatalog(catProd, lookups);

    const nextSysSup = clampStr(
      fromCat.sysSupplier || item.systemSupplierName || '',
      160
    );
    const pol =
      (nextSysSup
        ? lookups.policyBySysSupplier.get(normalizeWarehouseKey(nextSysSup))
        : undefined) ||
      fromCat.policy ||
      lookups.policyBySupplierName.get(
        normalizeWarehouseKey(catProd?.supplierName || item.supplierName)
      );

    const nextBarcode = clampStr(catProd?.barcode ?? item.barcode, 64);
    const nextName = clampStr(catProd?.productName || item.productName, 200);
    const nextUnit = clampStr(catProd?.unit ?? item.unit, 40);
    const nextSupplier = clampStr(
      catProd?.supplierName ?? (item.supplierName || pol?.supplierName || ''),
      160
    );
    const nextPolicy = clampStr(pol?.returnPolicy ?? item.returnPolicy ?? '', 600);
    const nextCategory = clampStr(pol?.category || item.category || 'Khác', 80);

    const changed =
      nextSysSup !== (item.systemSupplierName || '') ||
      nextBarcode !== item.barcode ||
      nextName !== item.productName ||
      nextUnit !== item.unit ||
      nextSupplier !== item.supplierName ||
      nextPolicy !== (item.returnPolicy || '') ||
      nextCategory !== item.category;

    if (changed) {
      updates.push({
        id: item.id,
        payload: {
          systemSupplierName: nextSysSup,
          barcode: nextBarcode,
          productName: nextName,
          unit: nextUnit,
          supplierName: nextSupplier,
          returnPolicy: nextPolicy,
          category: nextCategory,
          updatedAt: serverTimestamp(),
        },
        signature: `${item.id}:${nextSysSup}:${nextBarcode}:${nextName}:${nextUnit}:${nextSupplier}:${nextPolicy}:${nextCategory}`,
      });
    }
  }

  return updates;
}

export function computePromotionSyncUpdates(
  promotions: PromotionItem[],
  lookups: WarehouseLookups,
  canManagePromotions: boolean
): PendingFirestoreUpdate[] {
  const updates: PendingFirestoreUpdate[] = [];

  for (const item of promotions) {
    if (!canManagePromotions && item.status === 'completed') continue;
    const cat = lookups.catalogByCode.get(normalizeWarehouseKey(item.productCode));
    if (!cat) continue;

    const nextBarcode = clampStr(cat.barcode, 64);
    const nextName = clampStr(cat.productName || item.productName, 200);
    const nextUnit = clampStr(cat.unit, 40);
    const nextSell = clampNum(Math.round(cat.sellingPrice), 0, 1_000_000_000);
    const nextPromo = calcPromoPrice(nextSell, item.discountPercent);

    if (
      nextBarcode !== item.barcode ||
      nextName !== item.productName ||
      nextUnit !== item.unit ||
      nextSell !== item.sellingPrice ||
      nextPromo !== item.promoPrice
    ) {
      updates.push({
        id: item.id,
        payload: {
          barcode: nextBarcode,
          productName: nextName,
          unit: nextUnit,
          sellingPrice: nextSell,
          promoPrice: nextPromo,
          updatedAt: serverTimestamp(),
        },
        signature: `${item.id}:${nextBarcode}:${nextName}:${nextUnit}:${nextSell}:${nextPromo}`,
      });
    }
  }

  return updates;
}

export async function commitUpdateBatches(
  colName: 'expiryItems' | 'promotions',
  updates: PendingFirestoreUpdate[]
): Promise<number> {
  if (updates.length === 0) return 0;
  const chunkSize = 250;
  for (let i = 0; i < updates.length; i += chunkSize) {
    const batch = writeBatch(db);
    for (const u of updates.slice(i, i + chunkSize)) {
      batch.update(doc(db, colName, u.id), u.payload);
    }
    await batch.commit();
  }
  return updates.length;
}

export interface WarehouseSyncSummary {
  expirySynced: number;
  promotionsSynced: number;
  skippedNoExpiryPerm: boolean;
  skippedNoPromoPerm: boolean;
}

export async function syncWarehouseToLinkedModules(params: {
  catalogProducts: CatalogProduct[];
  supplierPolicies: SupplierReturnPolicy[];
  expiryItems: ExpiryItem[];
  promotions: PromotionItem[];
  canEditExpiry: boolean;
  canEditPromotions: boolean;
  canManagePromotions: boolean;
}): Promise<WarehouseSyncSummary> {
  const lookups = buildWarehouseLookups(
    params.catalogProducts,
    params.supplierPolicies
  );

  const expiryUpdates = computeExpirySyncUpdates(params.expiryItems, lookups);
  const promoUpdates = computePromotionSyncUpdates(
    params.promotions,
    lookups,
    params.canManagePromotions
  );

  let expirySynced = 0;
  let promotionsSynced = 0;

  if (params.canEditExpiry && expiryUpdates.length > 0) {
    expirySynced = await commitUpdateBatches('expiryItems', expiryUpdates);
  }
  if (params.canEditPromotions && promoUpdates.length > 0) {
    promotionsSynced = await commitUpdateBatches('promotions', promoUpdates);
  }

  return {
    expirySynced,
    promotionsSynced,
    skippedNoExpiryPerm: !params.canEditExpiry && expiryUpdates.length > 0,
    skippedNoPromoPerm: !params.canEditPromotions && promoUpdates.length > 0,
  };
}
