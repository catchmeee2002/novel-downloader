import { expect, test } from "@playwright/test";

test("opens the protected control panel and validates unsupported URLs", async ({ page }) => {
  await page.goto("/?token=test-token");
  await expect(page.getByRole("heading", { name: "Novel Downloader" })).toBeVisible();
  await expect(page).not.toHaveURL(/token=/);

  await page.getByLabel("小说详情页或书籍论坛页 URL").fill("https://www.esjzone.cc/");
  await page.getByRole("button", { name: "开始下载" }).click();
  await expect(page.getByText("当前仅支持 ESJ 小说详情页或书籍论坛目录页 URL")).toBeVisible();
});
