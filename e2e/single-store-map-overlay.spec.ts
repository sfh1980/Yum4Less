import { test, expect, type Locator, type Page } from "@playwright/test";
import { assertRecommendationsHaveMeals } from "@/lib/test-only/assert-recommendations-response";
import {
  completePantryAndSuggestRecipes,
  completeSettingsZipFlow,
  completeWelcomeFlow,
  resetAppPreferences,
  searchStoresFromZipWizard,
} from "./helpers";

test.describe("Single-store map overlay", () => {
  test.beforeEach(async ({ page }) => {
    await resetAppPreferences(page);
  });

  test("opens from Settings single-store picker and dismisses without losing form state", async ({
    page,
  }) => {
    const response = await searchStoresFromZipWizard(page);
    const marketBody = (await response.json()) as {
      market: {
        nearbyStores: Array<{
          id: string;
          chain: string;
          recommendationEnabled: boolean;
          name?: string;
        }>;
      };
    };
    const kroger = marketBody.market.nearbyStores.find(
      (store) => store.chain === "kroger" && store.recommendationEnabled,
    );
    expect(kroger, "23111 fixture should include ranked Kroger for map overlay").toBeTruthy();
    await page.getByRole("button", { name: "One store" }).click();

    const mapButton = page.getByRole("button", { name: new RegExp(`Show .* on map`) }).first();
    await expect(mapButton).toBeVisible({ timeout: 30_000 });
    await mapButton.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(page.locator(".single-store-map-overlay .nearby-stores-map")).toBeVisible();

    // Click the dimmed backdrop outside the panel — not the viewport center (panel/map).
    await page
      .locator(".single-store-map-overlay .map-overlay-backdrop")
      .click({ position: { x: 12, y: 12 } });
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Which stores should we use?" }),
    ).toBeVisible();
  });

  test("opens from meal card store plan on mobile viewport", async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await completeSettingsZipFlow(page);
    await completeWelcomeFlow(page);
    // Couple to POST /api/recommendations — "Dinner recommendations" heading alone is not
    // a rank-completion signal (false sync caused the historical accordion flake).
    const { body } = await completePantryAndSuggestRecipes(page);
    assertRecommendationsHaveMeals(body);

    const firstMealTrigger = page.locator(".meal-results-accordion-trigger").first();
    await expect(firstMealTrigger).toBeVisible({ timeout: 30_000 });
    await expect(firstMealTrigger).toHaveAttribute("aria-expanded", "false");
    await firstMealTrigger.click();
    await expect(firstMealTrigger).toHaveAttribute("aria-expanded", "true");
    // The trigger schedules a smooth scroll two frames later. Clicking Store
    // plan before that scroll stops lets the click land on another control.
    await waitForDocumentScrollToSettle(page);

    const expandedPanel = page.locator(".meal-results-accordion-panel").first();
    const storePlanTrigger = expandedPanel.getByRole("button", { name: "Store plan", exact: true });
    await clickWhenItIsTheHitTarget(storePlanTrigger);
    await expect(storePlanTrigger).toHaveAttribute("aria-expanded", "true");

    const mapButton = expandedPanel
      .locator(".card-section-panel")
      .getByRole("button", { name: /Show Kroger on map/i })
      .first();
    await clickWhenItIsTheHitTarget(mapButton);

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: /Kroger —/ })).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Dinner recommendations" })).toBeVisible();
  });
});

async function waitForDocumentScrollToSettle(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const root = document.scrollingElement ?? document.documentElement;
        let last = root.scrollTop;
        let stableFrames = 0;
        let frames = 0;
        const tick = () => {
          frames += 1;
          const now = root.scrollTop;
          if (now === last) {
            stableFrames += 1;
          } else {
            stableFrames = 0;
            last = now;
          }
          // scrollMealIntoView waits two frames, then may smooth-scroll.
          // Two unchanged frames after that means the scroll has stopped
          // or never started.
          if (frames >= 4 && stableFrames >= 2) {
            resolve();
            return;
          }
          window.requestAnimationFrame(tick);
        };
        window.requestAnimationFrame(tick);
      }),
  );
}

async function clickWhenItIsTheHitTarget(locator: Locator) {
  await expect(locator).toBeVisible();
  await locator.evaluate((element) => {
    element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  });
  await expect
    .poll(async () =>
      locator.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) {
          return false;
        }
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return hit === element || (hit !== null && element.contains(hit));
      }),
    )
    .toBe(true);
  await locator.click();
}
