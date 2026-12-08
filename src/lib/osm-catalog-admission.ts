import { shouldKeepGroceryMapPin } from "@/lib/osm-food-retail-discovery";
import { isOsmGroceryCatalogId } from "@/lib/grocery-file-same-chain-merge";

export type OsmCatalogAdmissionInput = {
  id: string;
  name: string;
  /** True when `osm_grocery_places` has this id and `closed_at` is null. */
  groceryPlaceOpen: boolean;
  /** Shop tag from that open row. Null when the row has no tag, or there is no row. */
  shopTag: string | null;
};

/**
 * An `osm-node` / `osm-way` catalog row stays only when it is still an open
 * grocery-file place and, when the shop tag is known, the shared keep rule
 * agrees. Locator and adapter rows are not osm ids, so they stay.
 * The row is not deleted.
 */
export function osmCatalogStoreStays(input: OsmCatalogAdmissionInput): boolean {
  if (!isOsmGroceryCatalogId(input.id)) {
    return true;
  }
  if (!input.groceryPlaceOpen) {
    return false;
  }
  if (input.shopTag === null) {
    return true;
  }
  return shouldKeepGroceryMapPin({ shopTag: input.shopTag, name: input.name });
}
