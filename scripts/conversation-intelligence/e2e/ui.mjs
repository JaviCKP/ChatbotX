import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { join } from "node:path"
import { recorder } from "./common.mjs"

const SETTINGS_TEXT = /Settings/
const INTENT_LABEL = /Customer Intent examples/
const SORT_BUTTONS = /Move up|Move down|Add OpenAI|Remove model/
const GENERAL_URL = /\/settings\/general$/
const INSIGHTS_LABEL = /Insights/
const MESSAGE_TEXT = /message/i
const SOURCE_LABEL = /Source 1/
const VERSION_LABEL = /Version 1/
const ISSUE_LABEL = /CI E2E delivery issue/
const require = createRequire(
  new URL("../../../apps/builder/package.json", import.meta.url),
)
const { chromium, expect: baseExpect } = require("@playwright/test")
// Development routes compile on first navigation, unlike a prebuilt CI server.
const expect = baseExpect.configure({ timeout: 60_000 })

export async function runUi(env, h, report, dir) {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.CI_REVIEW_CHROMIUM
      ? { executablePath: process.env.CI_REVIEW_CHROMIUM }
      : {}),
  })
  const context = await browser.newContext({
    baseURL: env.NEXT_PUBLIC_BUILDER_URL,
    locale: "en-US",
    viewport: { width: 1440, height: 1000 },
  })
  await context.tracing.start({ screenshots: true, snapshots: true })
  await context.route("**/*", (route) =>
    ["localhost", "127.0.0.1"].includes(new URL(route.request().url()).hostname)
      ? route.continue()
      : route.abort(),
  )
  const page = await context.newPage(),
    errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("console", (message) => {
    if (
      message.text().startsWith("Base UI:") ||
      message.text().includes("MISSING_MESSAGE")
    ) {
      errors.push(message.text().split("\n")[0])
    }
  })
  const f = h.fixture,
    path = `/space/${f.workspaceId}/settings/conversation-intelligence`
  const record = recorder(report)
  const test = async (name, fn) => {
    const pass = await record(name, fn)
    if (!pass) {
      await page
        .screenshot({
          path: join(dir, `failure-${report.length}.png`),
          fullPage: true,
        })
        .catch(() => {
          /* Preserve original test failure if the page has closed. */
        })
    }
  }
  try {
    const login = await context.request.post("/api/auth/sign-in/email", {
      data: { email: f.email, password: f.password },
      headers: { origin: env.NEXT_PUBLIC_BUILDER_URL },
      timeout: 180_000,
    })
    assert.equal(
      login.status(),
      200,
      "Fixture user must sign in through real auth",
    )
    const open = async () => {
      await page.goto(path, { waitUntil: "domcontentloaded", timeout: 180_000 })
      await expect(
        page.getByRole("heading", {
          name: "Conversation Intelligence",
          exact: true,
        }),
      ).toBeVisible({ timeout: 120_000 })
      await expect(
        page.getByText("CI First adapter", { exact: true }),
      ).toBeVisible({ timeout: 90_000 })
    }
    await test("UI: General entry, active Settings/General, Back to General", async () => {
      await page.goto(`/space/${f.workspaceId}/settings/general`, {
        waitUntil: "domcontentloaded",
        timeout: 180_000,
      })
      const link = page
        .locator(`a[href$="/settings/conversation-intelligence"]`)
        .first()
      await expect(link).toBeVisible({ timeout: 90_000 })
      await link.click()
      await open()
      await expect(
        page.getByRole("link", { name: "Back to General" }),
      ).toHaveAttribute("href", `/space/${f.workspaceId}/settings/general`)
      const general = page.getByRole("link", { name: "General", exact: true })
      await expect(general).toBeVisible()
      assert(
        (await general.getAttribute("class"))?.includes("border-neutral-700"),
        "General must be active",
      )
      const active = page
        .locator('[data-active="true"]')
        .filter({ hasText: SETTINGS_TEXT })
      assert((await active.count()) > 0, "Settings sidebar must be active")
    })
    await test("UI: defaults, fixed providers, save/reopen/cancel", async () => {
      await open()
      await expect(
        page.getByRole("button", { name: "Save", exact: true }),
      ).toBeVisible()
      const intents = page.getByRole("textbox", {
        name: INTENT_LABEL,
      })
      assert.equal((await intents.inputValue()).split(",").length, 20)
      assert.equal(
        await page
          .getByRole("button", {
            name: SORT_BUTTONS,
          })
          .count(),
        0,
      )
      const beforeSave = await h.settings(f)
      await page.getByRole("button", { name: "Save", exact: true }).click()
      await expect(
        page.getByText("Settings saved", { exact: true }),
      ).toBeVisible()
      const saved = await h.settings(f)
      assert.equal(saved.version, beforeSave.version || 1)
      const confirmation = page.getByText("Settings saved", { exact: true })
      await page.mouse.move(0, 0)
      await expect(confirmation).toBeHidden({ timeout: 15_000 })
      await page.getByRole("button", { name: "Save", exact: true }).click()
      await expect(confirmation).toBeVisible()
      assert.equal((await h.settings(f)).version, saved.version)
      await intents.fill("Delivery question, Đổi địa chỉ")
      await page.getByRole("button", { name: "Save", exact: true }).click()
      await expect
        // The first public API request compiles Next's full public router.
        // Match the HTTP helper's cold-start timeout; preserve the assertion.
        .poll(async () => (await h.settings(f)).intents.join(", "), {
          timeout: 180_000,
        })
        .toBe("Delivery question, Đổi địa chỉ")
      await page.reload()
      await expect(intents).toHaveValue("Delivery question, Đổi địa chỉ", {
        timeout: 90_000,
      })
      await intents.fill("Discard this draft")
      await page.getByRole("button", { name: "Cancel", exact: true }).click()
      await expect(intents).toHaveValue("Delivery question, Đổi địa chỉ")
      await page.getByRole("link", { name: "Back to General" }).click()
      await expect(page).toHaveURL(GENERAL_URL)
    })
    await test("UI: CAS conflict retains the unsaved draft", async () => {
      await open()
      const intents = page.getByRole("textbox", {
        name: INTENT_LABEL,
      })
      await intents.fill("Keep draft")
      await h.save(f, { enabled: false, intents: ["Other editor"] })
      await page.getByRole("button", { name: "Save", exact: true }).click()
      await expect(page.getByRole("alert")).toBeVisible({ timeout: 20_000 })
      await expect(intents).toHaveValue("Keep draft")
    })
    await test("UI: Insights manual preview, result and source evidence", async () => {
      await h.save(f)
      await h.control(f, "message", { text: "Please check my delivery" })
      await page.goto(
        `/space/${f.workspaceId}/inbox?conversationId=${f.conversationId}`,
        { waitUntil: "domcontentloaded", timeout: 180_000 },
      )
      await page
        .getByRole("tab", { name: INSIGHTS_LABEL })
        .click({ timeout: 90_000 })
      const insights = page.getByRole("tabpanel", { name: INSIGHTS_LABEL })
      await insights
        .getByRole("button", { name: "Analyze now", exact: true })
        .click({ timeout: 90_000 })
      const dialog = page.getByRole("dialog")
      await expect(dialog).toBeVisible()
      await expect(dialog).toContainText(MESSAGE_TEXT)
      const before = (await h.modelControl({})).calls.length
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
      await expect(dialog).not.toBeVisible()
      assert.equal((await h.modelControl({})).calls.length, before)
      await insights
        .getByRole("button", { name: "Analyze now", exact: true })
        .click()
      await dialog
        .getByRole("button", { name: "Analyze now", exact: true })
        .click()
      await h.complete(f)
      // A query error can unmount the panel and dialog. Still assert the result
      // below so a broken completed-result API cannot pass as a closed modal.
      if (await dialog.isVisible()) {
        await dialog
          .getByRole("button", { name: "Cancel", exact: true })
          .click()
      }
      await expect(
        page.getByText("CI E2E summary: customer requests delivery support.", {
          exact: true,
        }),
      ).toBeVisible({ timeout: 30_000 })
      await expect(
        page.getByText("Unresolved delivery request", { exact: true }),
      ).toBeVisible()
      await expect(
        page.getByText("Follow up on the missing order.", { exact: true }),
      ).toBeVisible()
      await page.getByRole("button", { name: SOURCE_LABEL }).first().click()
      await expect(
        page
          .locator("blockquote")
          .filter({ hasText: "Please check my delivery" }),
      ).toBeVisible()
      await page.screenshot({ path: join(dir, "inbox-desktop.png") })
    })
    await test("P3–4 UI: history selection, Latest and customer issue evidence", async () => {
      const panel = page.getByRole("tabpanel", { name: INSIGHTS_LABEL })
      const heading = panel.locator("summary", { hasText: "Analysis history" })
      const history = heading.locator("..")
      await expect(heading).toHaveCount(1)
      await heading.click()
      await history.getByRole("button").first().click()
      await history.getByRole("button", { name: VERSION_LABEL }).click()
      await expect(
        panel.getByRole("button", { name: "Analyze now", exact: true }),
      ).toHaveCount(0)
      await panel.getByRole("button", { name: "Latest", exact: true }).click()
      await expect(
        panel.getByRole("button", { name: "Analyze now", exact: true }),
      ).toBeVisible()
      await panel.getByRole("button", { name: ISSUE_LABEL }).click()
      await expect(
        panel.getByRole("heading", {
          name: "CI E2E delivery issue",
          exact: true,
        }),
      ).toBeVisible()
      await page.screenshot({ path: join(dir, "issues-history.png") })
    })
    await test("P4 UI: private correction refreshes the issue in Inbox", async () => {
      const panel = page.getByRole("tabpanel", { name: INSIGHTS_LABEL })
      await panel
        .getByRole("button", { name: "Edit issues", exact: true })
        .click()
      const dialog = page.getByRole("dialog")
      await dialog.locator('input[name="title"]').fill("Reviewed delivery")
      await dialog.locator("textarea").fill("Confirmed with the test courier")
      await dialog.getByRole("button", { name: "Save", exact: true }).click()
      await expect(dialog).toBeHidden()
      await expect(
        panel.getByRole("button", { name: "Reviewed delivery" }),
      ).toBeVisible()
      await page.screenshot({ path: join(dir, "issue-corrected.png") })
    })
    await test("P5 UI: four tabs, 26 cards, hide/reset, fullscreen, CSV and mobile", async () => {
      await page.goto(
        `/space/${f.workspaceId}/dashboard/conversation-intelligence`,
        { waitUntil: "domcontentloaded", timeout: 180_000 },
      )
      await expect(
        page.getByRole("heading", {
          name: "Conversation Intelligence",
          exact: true,
        }),
      ).toBeVisible()
      const tabs = page
        .getByRole("tablist", { name: "Conversation Intelligence" })
        .getByRole("tab")
      await expect(tabs).toHaveCount(4)
      await tabs.first().focus()
      await page.keyboard.press("ArrowRight")
      await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true")
      await expect(page).toHaveURL(
        (url) => url.searchParams.get("tab") === "issues",
      )
      await page.goBack()
      await expect(page).toHaveURL((url) => !url.searchParams.has("tab"))
      await expect(tabs.first()).toHaveAttribute("aria-selected", "true")
      await page.goForward()
      await expect(page).toHaveURL(
        (url) => url.searchParams.get("tab") === "issues",
      )
      await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true")
      let total = 0
      for (let i = 0; i < 4; i++) {
        await tabs.nth(i).click()
        await expect(tabs.nth(i)).toHaveAttribute("aria-selected", "true")
        await expect(
          page.getByRole("button", { name: "Fullscreen", exact: true }).first(),
        ).toBeVisible()
        total += await page
          .getByRole("button", { name: "Fullscreen", exact: true })
          .count()
      }
      assert.equal(total, 26)
      const findingRow = page
        .getByRole("row")
        .filter({ hasText: "Unresolved delivery request" })
        .first()
      await expect(findingRow.getByRole("link")).toHaveAttribute(
        "href",
        `/space/${f.workspaceId}/inbox?conversationId=${f.conversationId}`,
      )
      await expect(findingRow.getByRole("cell")).toHaveCount(4)
      await expect(page).toHaveURL(
        (url) => url.searchParams.get("tab") === "business",
      )
      const menus = page
        .getByRole("tabpanel")
        .getByRole("button", { name: "More", exact: true })
      const before = await menus.count()
      await menus.first().click()
      await page.getByRole("menuitem", { name: "Hide", exact: true }).click()
      await expect(menus).toHaveCount(before - 1)
      await page
        .getByRole("button", { name: "Reset view", exact: true })
        .click()
      await expect(menus).toHaveCount(before)
      await page.reload()
      await expect(tabs.nth(3)).toHaveAttribute("aria-selected", "true")
      await page
        .getByRole("button", { name: "Fullscreen", exact: true })
        .first()
        .click()
      await expect(page.getByRole("dialog")).toBeVisible()
      await page.keyboard.press("Escape")
      const download = page.waitForEvent("download")
      await page
        .getByRole("button", { name: "Export CSV", exact: true })
        .click()
      assert.equal(
        (await download).suggestedFilename(),
        "conversation-intelligence.csv",
      )
      for (const width of [1440, 1200, 390]) {
        await page.setViewportSize({ width, height: 844 })
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
          `Reports overflow ${width}`,
        )
        await page.screenshot({ path: join(dir, `reports-${width}.png`) })
      }
    })
    await test("UI: desktop/mobile settings and Inbox fit", async () => {
      for (const width of [1440, 1200, 390]) {
        await page.setViewportSize({ width, height: 844 })
        await open()
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
          `Settings overflow ${width}`,
        )
        await page.screenshot({ path: join(dir, `settings-${width}.png`) })
        await page.goto(
          `/space/${f.workspaceId}/inbox?conversationId=${f.conversationId}`,
          { waitUntil: "domcontentloaded", timeout: 90_000 },
        )
        await expect(
          page.getByText("Please check my delivery", { exact: true }).first(),
        ).toBeVisible({ timeout: 60_000 })
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
          `Inbox overflow ${width}`,
        )
        await page.screenshot({ path: join(dir, `inbox-${width}.png`) })
      }
    })
    await test("UI: no uncaught browser exceptions", async () =>
      assert.deepEqual(errors, []))
  } finally {
    await context.tracing.stop({ path: join(dir, "browser-trace.zip") })
    await browser.close()
  }
}
