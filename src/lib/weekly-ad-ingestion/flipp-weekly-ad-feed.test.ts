import { describe, expect, it } from "vitest";
import {
  buildFlippFlyersUrl,
  buildFlippWeeklyAdSearchUrl,
  fetchFlippSearchOffersForMerchant,
  flippFlyerList,
  flippSearchItems,
  parseFlippWeeklyAdItems,
  parseFlippWeeklyAdItemsForMerchant,
  readFlippMerchantFlyers,
  readFlippMerchantSearch,
  selectFlyersForWeeklyAdPersist,
} from "@/lib/weekly-ad-ingestion/flipp-weekly-ad-feed";

describe("flipp-weekly-ad-feed", () => {
  it("builds a merchant-scoped Flipp search URL", () => {
    expect(
      buildFlippWeeklyAdSearchUrl({ zipCode: "23111", merchantName: "Kroger" }),
    ).toBe(
      "https://backflipp.wishabi.com/flipp/items/search?locale=en-us&postal_code=23111&q=Kroger",
    );
    expect(
      buildFlippWeeklyAdSearchUrl({
        zipCode: "23111",
        flyerId: 7941582,
      }),
    ).toBe(
      "https://backflipp.wishabi.com/flipp/items/search?locale=en-us&postal_code=23111&flyer_id=7941582",
    );
  });

  it("sends only the 5-digit ZIP to Flipp", () => {
    expect(buildFlippFlyersUrl("23005-1234")).toBe(
      "https://backflipp.wishabi.com/flipp/flyers?locale=en-us&postal_code=23005",
    );
    expect(
      buildFlippWeeklyAdSearchUrl({ zipCode: "23005-1234", merchantName: "Walmart" }),
    ).toContain("postal_code=23005");
    expect(
      buildFlippWeeklyAdSearchUrl({ zipCode: "23005-1234", merchantName: "Walmart" }),
    ).not.toContain("23005-1234");
  });

  it("parses priced Flipp weekly-ad items with directional labels", () => {
    const offers = parseFlippWeeklyAdItems([
      {
        name: "Boneless Strip Steaks",
        current_price: 9.99,
        original_price: 12.99,
        post_price_text: "/lb With Card & Digital Coupon",
        sale_story: "-3.00 /LB",
        valid_from: "2026-05-20T04:00:00+00:00",
        valid_to: "2026-05-27T03:59:59+00:00",
        merchant_name: "Kroger",
      },
      {
        name: "Pork Back Ribs",
        current_price: null,
        original_price: null,
      },
      {
        name: "Strawberries",
        current_price: 4,
        pre_price_text: "2/",
        post_price_text: "With Card",
        valid_to: "2026-05-27T03:59:59+00:00",
        merchant_name: "Kroger",
      },
    ]);

    expect(offers).toEqual([
      expect.objectContaining({
        productName: "Boneless Strip Steaks",
        price: 9.99,
        validFrom: "2026-05-20T04:00:00+00:00",
        saleLabel: "Kroger · /lb With Card & Digital Coupon · -3.00 /LB",
      }),
      expect.objectContaining({
        productName: "Strawberries",
        price: 4,
        saleLabel: expect.stringContaining("2/ With Card"),
      }),
    ]);
  });

  it("builds Aldi and Food Lion merchant search URLs", () => {
    expect(
      buildFlippWeeklyAdSearchUrl({ zipCode: "23111", merchantName: "ALDI" }),
    ).toBe(
      "https://backflipp.wishabi.com/flipp/items/search?locale=en-us&postal_code=23111&q=ALDI",
    );
    expect(
      buildFlippWeeklyAdSearchUrl({ zipCode: "23111", merchantName: "Food Lion" }),
    ).toBe(
      "https://backflipp.wishabi.com/flipp/items/search?locale=en-us&postal_code=23111&q=Food+Lion",
    );
  });

  it("filters Flipp search results to the requested merchant", async () => {
    const offers = await fetchFlippSearchOffersForMerchant({
      zipCode: "23111",
      merchantName: "ALDI",
      fetchImpl: async () =>
        ({
          ok: true,
          json: async () => ({
            items: [
              {
                name: "Fresh Chicken Thighs",
                current_price: 2.49,
                merchant_name: "ALDI",
              },
              {
                name: "Unrelated Kroger Item",
                current_price: 3.99,
                merchant_name: "Kroger",
              },
            ],
          }),
        }) as Response,
    });

    expect(offers).toEqual([
      expect.objectContaining({
        productName: "Fresh Chicken Thighs",
        price: 2.49,
      }),
    ]);
  });

  it("prefers grocery-tagged flyers and drops apparel/electronics flyers", () => {
    const selected = selectFlyersForWeeklyAdPersist([
      {
        id: 1,
        merchant: "Walmart",
        name: "Weekly Grocery Ad",
        categories: ["Grocery"],
      },
      {
        id: 2,
        merchant: "Walmart",
        name: "Electronics Sale",
        categories: ["Electronics"],
      },
      {
        id: 3,
        merchant: "Walmart",
        name: "Apparel",
        categories_csv: "clothing,fashion",
      },
    ]);

    expect(selected).toEqual([
      expect.objectContaining({ id: 1, name: "Weekly Grocery Ad" }),
    ]);
  });

  it("keeps untagged grocery-chain flyers when no grocery category exists", () => {
    const selected = selectFlyersForWeeklyAdPersist([
      { id: 10, merchant: "ALDI", name: "ALDI Weekly Ad" },
      { id: 11, merchant: "ALDI", name: "Pharmacy", categories: ["pharmacy"] },
    ]);

    expect(selected).toEqual([expect.objectContaining({ id: 10 })]);
  });

  it("drops Dollar General general-merchandise Flipp lines when Food is tagged", () => {
    const offers = parseFlippWeeklyAdItemsForMerchant(
      [
        {
          name: "Clover Valley Spaghetti",
          current_price: 1,
          merchant_name: "Dollar General",
          _L1: "Food, Beverages & Tobacco",
        },
        {
          name: "LEGO Classic Bricks",
          current_price: 12.99,
          merchant_name: "Dollar General",
          _L1: "Toys & Games",
        },
      ],
      "Dollar General",
    );

    expect(offers.map((offer) => offer.productName)).toEqual([
      "Clover Valley Spaghetti",
    ]);
  });

  it("treats an expected empty flyer list and merchant search as proved empty", async () => {
    expect(flippFlyerList({ flyers: [] })).toEqual({ expected: true, flyers: [] });
    expect(flippSearchItems({ items: [] })).toEqual({ expected: true, items: [] });
    expect(flippFlyerList({ error: "nope" }).expected).toBe(false);
    expect(flippSearchItems({ items: "nope" }).expected).toBe(false);

    const search = await readFlippMerchantSearch({
      zipCode: "23005",
      merchantName: "Food Lion",
      fetchImpl: async () =>
        ({
          ok: true,
          json: async () => ({ items: [] }),
        }) as Response,
    });
    const flyers = await readFlippMerchantFlyers({
      zipCode: "23005",
      merchantName: "Food Lion",
      fetchImpl: async (url) => {
        const href = String(url);
        if (href.includes("/flipp/flyers")) {
          return {
            ok: true,
            json: async () => ({
              flyers: [{ id: 9, merchant: "Publix" }],
            }),
          } as Response;
        }
        throw new Error(`unexpected ${href}`);
      },
    });

    expect(search.provedEmpty).toBe(true);
    expect(search.requestFailed).toBe(false);
    expect(search.detail?.itemsTotal).toBe(0);
    expect(search.detail?.itemsForMerchant).toBe(0);
    expect(flyers.provedEmpty).toBe(true);
    expect(flyers.requestFailed).toBe(false);
    expect(flyers.detail).toMatchObject({
      flyersTotal: 1,
      flyersForMerchant: 0,
      flyersSelected: 0,
      lookupsTried: 0,
      lookupsFailed: 0,
    });
  });

  it("counts other merchants and a failed flyer lookup without throwing", async () => {
    const search = await readFlippMerchantSearch({
      zipCode: "23005",
      merchantName: "Walmart",
      fetchImpl: async () =>
        ({
          ok: true,
          json: async () => ({
            items: [
              { merchant_name: "Target", name: "Bananas", current_price: 0.5 },
              { merchant_name: "Lidl", name: "Milk", current_price: 2 },
              { merchant_name: "Target", name: "Bread", current_price: 1 },
            ],
          }),
        }) as Response,
    });
    expect(search.offers).toEqual([]);
    expect(search.provedEmpty).toBe(true);
    expect(search.detail).toMatchObject({
      itemsTotal: 3,
      itemsForMerchant: 0,
      merchantNamesSeen: ["Target", "Lidl"],
      merchantNamesTruncated: false,
    });

    const flyers = await readFlippMerchantFlyers({
      zipCode: "23005",
      merchantName: "Walmart",
      fetchImpl: async (url) => {
        const href = String(url);
        if (href.includes("/flipp/flyers")) {
          return {
            ok: true,
            json: async () => ({
              flyers: [
                { id: 1, merchant: "Target" },
                { id: 2, merchant: "Walmart", categories: ["Grocery"] },
              ],
            }),
          } as Response;
        }
        return { ok: false, status: 503 } as Response;
      },
    });
    expect(flyers.offers).toEqual([]);
    expect(flyers.requestFailed).toBe(true);
    expect(flyers.provedEmpty).toBe(false);
    expect(flyers.detail).toMatchObject({
      flyersTotal: 2,
      flyersForMerchant: 1,
      flyersSelected: 1,
      lookupsTried: 1,
      lookupsFailed: 1,
    });
  });

  it("throws on an HTTP failure and flags an unexpected body", async () => {
    await expect(
      readFlippMerchantSearch({
        zipCode: "23005",
        merchantName: "Food Lion",
        fetchImpl: async () => ({ ok: false, status: 404 }) as Response,
      }),
    ).rejects.toThrow(/HTTP 404/);

    const unexpected = await readFlippMerchantFlyers({
      zipCode: "23005",
      merchantName: "Food Lion",
      fetchImpl: async () =>
        ({
          ok: true,
          json: async () => ({ message: "maintenance" }),
        }) as Response,
    });
    expect(unexpected.provedEmpty).toBe(false);
    expect(unexpected.requestFailed).toBe(true);
    expect(unexpected.offers).toEqual([]);
  });
});
